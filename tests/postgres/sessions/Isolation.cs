using System.Threading.Channels;
using Npgsql;
using static Operations;

// Test-only endpoints deliberately omit ownership filters or target a foreign row.
// The request body is never used to set the transaction's account.
static class Isolation
{
    public static void MapIsolation(this IEndpointRouteBuilder endpoints, NpgsqlDataSource pool)
    {
        var runtime = new Runtime(pool);
        async Task<IResult> Run(HttpRequest request, Func<NpgsqlConnection, Task<IResult>> operation)
        {
            var authorization = request.Headers.Authorization.ToString();
            try
            {
                return await runtime.LeaseAsync(db => Session.RunAsync(db, authorization, _ => operation(db)));
            }
            catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.InsufficientPrivilege)
            {
                return Results.StatusCode(403);
            }
        }

        endpoints.MapGet("/probe/rows", (HttpRequest request) =>
            Run(request, async db => Results.Json(await ReadAll(db))));
        endpoints.MapPost("/probe/insert", (HttpRequest request, Operation row) =>
            Run(request, async db => Results.Json(await Insert(db, row))));
        endpoints.MapPost("/probe/transfer", (HttpRequest request, Operation row) =>
            Run(request, async db => Results.Json(await Write(db, """
                UPDATE mood.account_operations SET account_id = $1, operation_id = $2 WHERE operation_id = $3
                """, row.AccountId, Guid.NewGuid(), row.OperationId))));
        endpoints.MapPost("/probe/edit", (HttpRequest request, Operation row) => Run(request, async db =>
        {
            var updated = await Write(db, """
                UPDATE mood.account_operations SET operation_id = $1 WHERE account_id = $2 AND operation_id = $3
                """, Guid.NewGuid(), row.AccountId, row.OperationId);
            var deleted = await Write(db, "DELETE FROM mood.account_operations WHERE account_id = $1", row.AccountId);
            return Results.Json(new { updated, deleted });
        }));

        // Pause one worker after rollback, with no connection held. Let the driver
        // interleave requests or invalidate the session before retrying the job.
        var paused = Channel.CreateBounded<TaskCompletionSource>(1);
        async Task<IResult> Retry(HttpRequest request, CancellationToken token,
            Func<NpgsqlConnection, Guid, byte[], Task<IResult>> operation)
        {
            var authorization = request.Headers.Authorization.ToString();
            IResult? result = null;
            using var worker = new RetryWorker(async attempt =>
            {
                result = await runtime.LeaseAsync(db => Session.RunAsync(db, authorization, async (account, session) =>
                {
                    var response = await operation(db, account, session);
                    if (attempt == 1)
                    {
                        if (response is not IStatusCodeHttpResult { StatusCode: 200 or 204 })
                            throw new InvalidOperationException("Expected successful initial write");
                        throw new RetryWorker.Interrupted();
                    }
                    return response;
                }));
            }, async () =>
            {
                var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                if (!paused.Writer.TryWrite(resume)) throw new InvalidOperationException("Worker already paused");
                await resume.Task.WaitAsync(TimeSpan.FromSeconds(15), token);
            });
            await worker.StartAsync(token);
            await worker.ExecuteTask!;
            return result!;
        }
        endpoints.MapPost("/probe/worker", (HttpRequest request, Operation row, CancellationToken token) =>
            Retry(request, token, async (db, account, _) =>
            {
                if (await Insert(db, new Operation(account, row.OperationId)) != 1)
                    throw new InvalidOperationException("Worker insert failed");
                return Results.NoContent();
            }));
        endpoints.MapPost("/probe/revision-worker", (HttpRequest request, Revisions.Request body, CancellationToken token) =>
            Retry(request, token, (db, account, session) =>
                Revisions.AuthorizeAndStore(db, account, session, body, token)));
        endpoints.MapGet("/probe/paused", async (CancellationToken token) =>
        {
            await paused.Reader.WaitToReadAsync(token).AsTask().WaitAsync(TimeSpan.FromSeconds(5));
            return Results.NoContent();
        });
        endpoints.MapPost("/probe/resume", () =>
            paused.Reader.TryRead(out var resume) && resume.TrySetResult() ? Results.NoContent() : Results.Conflict());
    }
}
