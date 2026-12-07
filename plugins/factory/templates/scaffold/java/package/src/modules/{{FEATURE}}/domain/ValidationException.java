package modules.{{FEATURE}}.domain;

/** A value breaks a rule of the domain. The interface layer maps it to a 422 problem. */
public final class ValidationException extends RuntimeException {
    public ValidationException(String message) {
        super(message);
    }
}
