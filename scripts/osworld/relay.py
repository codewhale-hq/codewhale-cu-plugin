"""Private guest relay. The session has one serial caller and a separate close request."""
import json
import os
from pathlib import Path
from select import select
import socket
import subprocess
import sys
import time

BASE = Path("/tmp/cu-bench")
SOCKET = str(BASE / "cu.sock")
REPLY_MS = 250
SOCKET_SECONDS = 90
CALLER_TIMEOUT = "codewhale/timeout_ms"


def _deliver(client, reply):
    try:
        client.sendall(reply)
    except (BrokenPipeError, ConnectionResetError):
        # CU already handled this request. Keep serving shutdown for grading.
        pass


def _submit(cu, request):
    cu.stdin.write((json.dumps(request, separators=(",", ":")) + "\n").encode())
    cu.stdin.flush()


def _budget(request):
    """Strip the guest transport field before MCP, including elapsed relay time."""
    deadline = request.pop("_guest_deadline", None)
    if deadline is None:
        return True  # Standalone callers do not opt into a session deadline.
    remaining = min(int((deadline - time.monotonic()) * 1000), SOCKET_SECONDS * 1000)
    if remaining <= REPLY_MS:
        return False
    request["params"]["_meta"] = {CALLER_TIMEOUT: remaining - REPLY_MS}
    return True


def _exchange(server, client, cu, request):
    if select([server, client], [], [], 0)[0] or not _budget(request):
        # Even if a shutdown arrived first, no input left this relay.
        _deliver(client, b"expired\n")
        return
    start = time.monotonic()
    _submit(cu, request)
    if "id" not in request:
        return
    # Never wait for an MCP reply to a cancelled request. On host timeout the
    # guest's /execute client may remain alive until the separate close arrives.
    pending = b""
    while True:
        ready = select([cu.stdout, client, server], [], [])[0]
        if cu.stdout not in ready:
            _submit(cu, {"jsonrpc": "2.0", "method": "notifications/cancelled",
                         "params": {"requestId": request["id"]}})
            return
        chunk = os.read(cu.stdout.fileno(), 65536)
        if not chunk:
            raise EOFError("CU exited without a reply")
        *lines, pending = (pending + chunk).split(b"\n")
        for line in lines:
            reply = json.loads(line)
            if reply.get("id") == request["id"]:
                now = time.monotonic()
                if request["method"] == "initialize":
                    reply["_guest_time"] = now
                elif request["method"] == "tools/call":
                    reply["_cu_ms"] = round((now - start) * 1000, 1)
                _deliver(client, (json.dumps(reply) + "\n").encode())
                return


def serve(grant, executables=""):
    env = dict(os.environ, CODEWHALE_CU_APP="off", CODEWHALE_CU_DISABLE_RUN_SCRIPT="1",
               CODEWHALE_CU_STATE_DIR=str(BASE / "state"), CODEWHALE_CU_GRANT=grant)
    env.pop("CODEWHALE_CU_INPUT_EXECUTABLES", None)
    if executables:
        env["CODEWHALE_CU_INPUT_EXECUTABLES"] = executables
    with socket.socket(socket.AF_UNIX) as server, subprocess.Popen(
            [str(BASE / "node"), "mcp/server.mjs"], cwd=BASE / "plugin", env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as cu:
        server.bind(SOCKET)
        server.listen(1)
        server.settimeout(480)
        while True:
            with server.accept()[0] as client:
                line = client.makefile("rb").readline(131072)
                if not line.endswith(b"\n"):
                    continue
                request = json.loads(line)
                if request.get("method") == "close":
                    try:
                        cu.communicate(timeout=10)  # Close stdin and drain any late reply.
                    except subprocess.TimeoutExpired:
                        cu.kill()
                    if cu.wait() == 0:
                        _deliver(client, b"closed\n")
                    return
                _exchange(server, client, cu, request)


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1] == "serve":
        serve(*sys.argv[2:])
    else:
        with socket.socket(socket.AF_UNIX) as sock:
            sock.settimeout(SOCKET_SECONDS)
            sock.connect(SOCKET)
            sock.sendall((sys.argv[1] + "\n").encode())
            print(sock.makefile("rb").readline().decode(), end="")
