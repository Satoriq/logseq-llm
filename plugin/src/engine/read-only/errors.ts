/**
 * A safe refusal from the bounded native-read surface. The future ToolRunner
 * adapter maps only this error to a model-visible input error; host and graph
 * failures remain opaque unexpected errors.
 */
export class PluginEngineReadToolError extends Error {}
