from typing import Literal

ErrorCode = Literal[
    "INVALID_INPUT", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "TEMPORARY_UNAVAILABLE"
]


class OperationError(Exception):
    def __init__(self, code: ErrorCode) -> None:
        super().__init__(code)
