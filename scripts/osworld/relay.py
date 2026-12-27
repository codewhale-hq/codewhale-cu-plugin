"""Private guest process. Run CU over stdio, handling one request at a time."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys

BASE = Path("/tmp/cu-bench")
SOCKET = str(BASE / "cu.sock")


def _deliver(client, reply):
    try:
        client.sendall(reply)
    except (BrokenPipeError, ConnectionResetError):
        # CU already handled this request. Keep serving shutdown for grading.
        pass


def serve(grant):
    env = dict(os.environ, CODEWHALE_CU_APP="off", CODEWHALE_CU_DISABLE_RUN_SCRIPT="1",
               CODEWHALE_CU_STATE_DIR=str(BASE / "state"), CODEWHALE_CU_GRANT=grant)
    with socket.socket(socket.AF_UNIX) as server, subprocess.Popen(
            [str(BASE / "node"), "mcp/server.mjs"], cwd=BASE / "plugin", env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as cu:
        server.bind(SOCKET)
        server.listen(1)
        server.settimeout(480)
        while True:
            with server.accept()[0] as client:
                line = client.makefile("rb").readline(131072)
                request = json.loads(line)
                if request.get("method") == "close":
                    cu.stdin.close()
                    cu.wait(timeout=10)
                    _deliver(client, b"closed\n")
                    return
                cu.stdin.write(line)
                cu.stdin.flush()
                if "id" in request:
                    for reply in cu.stdout:
                        if json.loads(reply).get("id") == request["id"]:
                            _deliver(client, reply)
                            break


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1] == "serve":
        serve(sys.argv[2])
    else:
        with socket.socket(socket.AF_UNIX) as sock:
            # More than CU's 60-second deadline and less than the VM request limit.
            sock.settimeout(90)
            sock.connect(SOCKET)
            sock.sendall((sys.argv[1] + "\n").encode())
            print(sock.makefile("rb").readline().decode(), end="")
