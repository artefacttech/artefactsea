"""The error a domain rule raises."""


class ValidationError(Exception):
    """A value breaks a rule of the domain. The interface layer maps it to a 422 problem."""
