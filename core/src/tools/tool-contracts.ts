/** Errors a tool returns to a model as an ordinary tool result, never a crash. */
export class ToolInputError extends Error {}

export function argString(args: Record<string, unknown>, key: string, options: { required: true; max: number }): string;
export function argString(
  args: Record<string, unknown>,
  key: string,
  options: { required: boolean; max: number },
): string | undefined;

export function argString(
  args: Record<string, unknown>,
  key: string,
  options: { required: boolean; max: number },
): string | undefined {
  const argumentValue = args[key];

  if (argumentValue === undefined || argumentValue === null || argumentValue === '') {
    if (options.required) throw new ToolInputError(`"${key}" is required`);

    return undefined;
  }

  if (typeof argumentValue !== 'string') throw new ToolInputError(`"${key}" must be a string`);
  if (argumentValue.length > options.max) throw new ToolInputError(`"${key}" is too long (max ${options.max})`);
  if (argumentValue.includes('\0')) throw new ToolInputError(`"${key}" contains a NUL byte`);

  return argumentValue;
}

export function argInt(
  args: Record<string, unknown>,
  key: string,
  options: { min: number; max: number; fallback: number },
): number {
  const argumentValue = args[key];
  if (argumentValue === undefined || argumentValue === null) return options.fallback;

  if (typeof argumentValue !== 'number' || !Number.isInteger(argumentValue)) {
    throw new ToolInputError(`"${key}" must be an integer`);
  }

  return Math.min(options.max, Math.max(options.min, argumentValue));
}

export function argBool(args: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const argumentValue = args[key];
  if (argumentValue === undefined || argumentValue === null) return fallback;
  if (typeof argumentValue !== 'boolean') throw new ToolInputError(`"${key}" must be true or false`);

  return argumentValue;
}
