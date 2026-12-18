import { objectInput } from '../../../core/src/tools/input-schema.ts';
import { plainOutput } from '../../../core/src/tools/plain-output.ts';
import { memoryTopicText } from '../../../core/src/memory/memory-outline.ts';
import type { ToolDef } from '../tools/tool-contracts/index.ts';
import { argString } from '../tools/tool-contracts/index.ts';
import type { MemoryPage } from './memory-page/index.ts';

export const READ_MEMORY_TOOL = 'read_memory';
const MAX_TOPIC_ARGUMENT_CHARS = 300;
const BLOCK_ID = /\[id:([^\]\s]+)\]/g;

/** Opens the parts of memory that didn't go with the message, with the ids that replacing one needs. */
export function readMemoryTool(memory: MemoryPage): ToolDef {
  return {
    name: READ_MEMORY_TOOL,
    kind: 'read',
    description:
      "Read the user's AI memory page with the id of each memory. Give a topic to open only that one. " +
      'Use it when a topic listed in the memory matters for the answer, and before replacing or forgetting a memory.',
    inputSchema: objectInput({
      topic: { type: 'string', description: 'Exact topic name; leave it out for everything' },
    }),
    label: () => 'reading memory',
    run: async (toolArguments, { locality }) => {
      const topic = argString(toolArguments, 'topic', { required: false, max: MAX_TOPIC_ARGUMENT_CHARS });
      const view = await memory.view(locality);
      if (view.state === 'unavailable') return plainOutput("Memory isn't available right now.");
      if (view.text === '') return plainOutput('Memory is empty.');

      const text = topic === undefined ? view.text : memoryTopicText(view.text, topic);

      if (text === null) {
        return plainOutput(`No topic named "${topic}". Call read_memory without a topic to see them all.`);
      }

      return { text, sentUuids: [...text.matchAll(BLOCK_ID)].map((match) => match[1] as string), hiddenCount: 0 };
    },
  };
}
