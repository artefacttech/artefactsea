"""Starts the deployable. Add the HTTP server, consumer or job loop here.

The Python profile in docs/conventions/python.md shows the command that runs it.
"""

import json
import sys
from datetime import UTC, datetime

from ...shared.logging.logger import exception_fields
from .composition import compose


def main() -> int:
    """Start the deployable. Catch an error once, log it, and exit non-zero."""
    try:
        app = compose()
        app.logger.log("info", "service.started", f"{app.config.service} started")
    except Exception as error:
        line = {
            "ts": datetime.now(UTC).isoformat(),
            "level": "error",
            "msg": "{{DEPLOYABLE}} failed to start",
            "event": "service.failed",
            "service": "{{DEPLOYABLE}}",
            **exception_fields(error),
        }
        sys.stdout.write(json.dumps(line) + "\n")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
