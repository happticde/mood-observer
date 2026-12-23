# Domain model

These concepts define the [approved product behavior](product-spec.md).
Storage and implementation remain open.

## Observations and actions

| Concept | Meaning |
| --- | --- |
| Indicator | A user-defined sign with a color and a recording mode. Users can revise it as their understanding changes. |
| Observation | A dated record of an indicator, its meaning at the time and its source. A correction changes the record deliberately. |
| Daily selection | One active occurrence per indicator per day. Selecting it again removes that selection. |
| Repeatable event | One timestamp per occurrence. Each tap adds one. Undo removes only the intended occurrence. |
| Recovery action | Something the user chooses to do, such as a short break. It can be recorded through a linked indicator. |
| Self-check | An optional personal impression captured separately from the calculated signal. |
| Recommendation | A user-defined suggestion for yellow or red. Showing or dismissing it creates no observation. |

**Example.** Seven short breaks over a working day produce seven events.
After syncing twice, both devices should still show seven events.
A later model can distinguish spaced breaks from
clustered ones. No fixed number of breaks defines success.

## Calendar days and corrections

Use the same time zone for each user's observations, daily signals and
device authorization dates. Suggest the local zone at setup and let the
user change it. Traveling or changing a device's local settings alone
does not change the user's zone. A new zone applies prospectively.
Preserve assigned calendar dates and each device's first accessible day.

If a device captures offline during a zone change, keep the day shown
at capture. Use the new zone for captures after the device verifies it.
If the dates differ, offer a [deliberate correction](user-journeys.md#record-offline-during-a-time-zone-change)
within the user's permissions. Sync and retry never move an observation.

An explicit date correction changes the effective day. Recompute the
affected days under the [daily signal rules](#daily-signal). A device
needs write access to both days to make that move. Use the corrected
day to determine who may read the current version. Earlier versions
retain their original [access boundaries](../architecture/decisions/008-device-identity-and-recovery.md#date-corrections).

## Daily signal

Start each calendar day with no observations. Recompute after an addition,
correction or removal. Apply the first matching rule to the user's observations.

| Evidence for the day | Calculated result |
| --- | --- |
| At least one red indicator | Red |
| No red and at least one yellow | Yellow |
| Only green indicators | Green |
| No observations | Unknown |

Explain the result using the contributing indicators. Seven green events and
one red event still yield red. A self-check has no effect on this calculation.
When comparing with an earlier impression, preserve the result as seen at
that time so later entries do not silently change the comparison.

**Incomplete delivery.** A new device with verified current configuration
can record while eligible entries are still arriving. Apply the same rules
to available evidence and label the result provisional until known gaps
close. This also applies to an unknown result. Keep the label with a
comparison as seen. Recompute the live result after delivery. Missing keys
are no evidence of inactivity. Respect the self-check before revealing any
result, including a provisional one.

Missing entries can trigger a separate yellow reminder and eventually a red
warning. Label the cause explicitly. The observed status remains unknown.
Inactivity is neither evidence of strain nor evidence of recovery.

## Longer periods

Only green days count as recovery. Red followed by yellow is one continuous
period of strain. Keep unknown days visible as gaps. How gaps affect streak
length remains open.

The initial load model adds more load for red than yellow, reduces load for
green and grants no reduction for missing data. Consider the length of runs,
frequency, spacing of events and recent direction. Give repeated, distributed
breaks more credit than a single break without allowing them to erase a red
daily signal or turn a yellow day into a recovery day.

Review candidate rules against two months with the same six red days. Six
consecutive red days at the end should raise more concern than six separated
by green days. Keep the underlying observations and identify the rule version
so comparisons can be reproduced when the model changes.

## Other perspectives

Keep a trusted person's observations separate from the user's observations
and self-check. For a critical disagreement, show both views and a prominent
red alert pending reflection. Acknowledgment preserves both original records.
The alert must remain visible in Zen mode. Define resolution behavior before
releasing shared observations.
