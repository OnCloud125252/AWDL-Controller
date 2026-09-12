#!/usr/bin/env python3
"""A stand-in for the root daemon, so the agent can be tested without root.

It speaks the same one-line request / one-JSON-line reply protocol and records
every request, which is what the agent test asserts on.
"""
import json
import os
import socket
import sys
import threading

SOCKET_PATH = sys.argv[1]
LOG_PATH = sys.argv[2]

state = {"mode": "allowed", "until": 0}
lock = threading.Lock()


def record(request):
    with open(LOG_PATH, "a") as log:
        log.write(request + "\n")


def handle(request):
    with lock:
        if request == "status":
            pass
        elif request == "block":
            state["mode"] = "blocked"
            state["until"] = 0
        elif request.startswith("block "):
            state["mode"] = "blocked"
            state["until"] = int(request.split(" ", 1)[1])
        elif request == "allow":
            state["mode"] = "allowed"
            state["until"] = 0
        else:
            return {"ok": False, "error": "unknown command"}

        return {
            "ok": True,
            "version": 1,
            "mode": state["mode"],
            "until": state["until"],
            "interfaceUp": state["mode"] == "allowed",
            "interventions": 0,
            "boot": "remember",
        }


if os.path.exists(SOCKET_PATH):
    os.unlink(SOCKET_PATH)

server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
server.bind(SOCKET_PATH)
server.listen(8)
print("mock helper ready", flush=True)

while True:
    connection, _ = server.accept()
    try:
        data = connection.recv(1024).decode("utf8").strip()
        if not data:
            continue
        record(data)
        # Compact, like the real C daemon's snprintf output.
        reply = json.dumps(handle(data), separators=(",", ":"))
        connection.sendall((reply + "\n").encode("utf8"))
    finally:
        connection.close()
