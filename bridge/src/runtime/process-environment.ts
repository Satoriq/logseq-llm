/** Copies only explicit environment keys into a child process, optionally with fixed additions. */
export function createLimitedProcessEnvironment(environmentKeys: readonly string[], fixedValues: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const childEnvironment: NodeJS.ProcessEnv = { ...fixedValues };
  for (const environmentKey of environmentKeys) {
    const environmentValue = process.env[environmentKey];
    if (environmentValue !== undefined) childEnvironment[environmentKey] = environmentValue;
  }
  return childEnvironment;
}
