/** A value breaks a rule of the domain. The interface layer maps it to a 422 problem. */
export class ValidationError extends Error {
  override readonly name = "ValidationError";
}
