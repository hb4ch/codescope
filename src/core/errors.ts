export class FriendlyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FriendlyError';
  }
}

export function userFacingError(error: unknown): string {
  if (error instanceof FriendlyError) {
    return error.message;
  }
  if (error instanceof Error && error.name === 'Canceled') {
    return 'Request cancelled.';
  }
  return 'CodeScope could not complete that request. Try again or choose another model.';
}
