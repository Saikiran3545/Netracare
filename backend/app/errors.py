from __future__ import annotations


class ApiError(Exception):
    """An error the API returns as JSON: {reason_code, message}."""

    def __init__(self, status_code: int, reason_code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.reason_code = reason_code
        self.message = message


class RuleViolation(ApiError):
    """A clinic rule said no. Always HTTP 409 with a reason code."""

    def __init__(self, reason_code: str, message: str) -> None:
        super().__init__(409, reason_code, message)
