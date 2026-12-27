"""Opt-in Ubuntu desktop evaluation. See README.md for the adapter protocol."""
import argparse
import json
import os
from pathlib import Path

from .runner import GUI_INPUTS, run
from .stage import REPO, stage
from .tasks import KEYS, regrade


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("stage").add_argument("--live", action="store_true")
    for name in ("run", "regrade"):
        cmd = commands.add_parser(name)
        cmd.add_argument("directory", type=Path)
        cmd.add_argument("tasks", nargs="+", choices=KEYS)
        if name == "run":
            cmd.add_argument("--agent", type=Path, required=True)
            cmd.add_argument("--model", required=True)
            cmd.add_argument("--gui-only", nargs="?", const=GUI_INPUTS, metavar="EXECUTABLES",
                             help="Restrict input to a colon-separated list of guest GUI executable paths")
    args = parser.parse_args()
    if args.command == "stage":
        stage(args.live)
    elif args.command == "regrade":
        for key in args.tasks:
            print(json.dumps(regrade(key, args.directory / key)))
    else:
        if args.directory.resolve().is_relative_to(REPO):
            parser.error("Store private runs outside the checkout")
        run(args.tasks, args.directory, args.agent, args.model, args.gui_only)


if __name__ == "__main__":
    main()
