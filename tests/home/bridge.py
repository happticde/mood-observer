"""Carry fixture commands and Chrome connections over the container's two pipes."""

import base64
import json
import os
import select
import socket


def serve(process, action, port):
    peers = {}
    os.set_blocking(process.stdin.fileno(), False)

    def reply(*frame):
        data = memoryview((json.dumps(frame) + "\n").encode())
        while data:
            if not select.select([], [process.stdin], [], 10)[1]:
                raise RuntimeError("Browser runner stopped reading")
            sent = os.write(process.stdin.fileno(), data)
            data = data[sent:]

    def disconnect(key):
        if key in peers:
            peers.pop(key).close()
            reply("end", key)

    def receive(kind, key, name=None, arg=None):
        if kind == "call":
            try:
                value = action(name, arg)
            except Exception:
                # Never send subprocess errors, device details or arguments back.
                reply("error", key)
            else:
                reply("result", key, value)
        elif kind == "open" and name in ("desktop", "android") and key not in peers:
            # Only the host knows the ports. Chrome might still be starting.
            number = port(name)
            if not isinstance(number, int) or not 1 <= number <= 65535:
                raise RuntimeError("Missing browser port")
            try:
                peers[key] = socket.create_connection(("127.0.0.1", number), timeout=10)
            except OSError:
                reply("end", key)
        elif kind == "data":
            if key in peers:
                try:
                    peers[key].sendall(base64.b64decode(name, validate=True))
                except OSError:
                    disconnect(key)
        elif kind == "end":
            if key in peers:
                peers.pop(key).close()
        elif kind == "done":
            reply("result", key)
            return True
        else:
            raise RuntimeError("Invalid browser bridge request")

    buffer = bytearray()
    try:
        while True:
            readers = {sock: key for key, sock in peers.items()}
            ready, _, _ = select.select([*readers, process.stdout], [], [], 150)
            if not ready:
                raise RuntimeError("Browser runner timed out")
            for stream in ready:
                if stream is process.stdout:
                    chunk = os.read(stream.fileno(), 65536)
                    if not chunk:
                        raise RuntimeError("Browser runner disconnected")
                    buffer.extend(chunk)
                    while b"\n" in buffer:
                        line, _, buffer = buffer.partition(b"\n")
                        if receive(*json.loads(line)):
                            return
                else:
                    key = readers[stream]
                    try:
                        data = stream.recv(65536)
                    except OSError:
                        data = b""
                    if data:
                        reply("data", key, base64.b64encode(data).decode())
                    else:
                        disconnect(key)
    except (OSError, ValueError, TypeError):
        raise RuntimeError("Browser bridge transport failed") from None
    finally:
        for sock in peers.values():
            sock.close()
