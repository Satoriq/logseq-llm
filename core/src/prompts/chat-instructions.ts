export function withChatInstructions(system: string, instructions?: string): string {
  return instructions?.trim() ? `${system}\n\n# Instructions for this chat\n\n${instructions.trim()}` : system;
}
