/** Text only. Never include credentials, CLI arguments, media bytes or process environments. */
export type PromptView = {
  model: string;
  resumed: boolean;
  sections: { label: string; text: string }[];
  warnings: string[];
};
