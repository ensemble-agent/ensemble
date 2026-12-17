import type { ChatMessage } from './types.js';

export type ChatTimelineWorkItem =
  | {
      type: 'thought';
      id: string;
      text: string;
      isStreaming: boolean;
    }
  | {
      type: 'tool_call';
      id: string;
      toolCallId: string;
    };

export type ChatTimelineSegment =
  | {
      type: 'work';
      id: string;
      items: ChatTimelineWorkItem[];
      isLive: boolean;
    }
  | {
      type: 'text';
      id: string;
      text: string;
    }
  | {
      type: 'artifact';
      id: string;
      artifactId: string;
    };

type TimelineMessage = Pick<
  ChatMessage,
  'blocks' | 'thought' | 'toolCalls' | 'content' | 'isStreaming'
>;

/**
 * Builds the chronological chat timeline, grouping consecutive agent work
 * (reasoning/thoughts and tool calls) into expandable Work sections while
 * leaving agent text and artifact cards as standalone segments so the UI can
 * render work -> text -> work -> text.
 */
export function buildChatTimeline(message: TimelineMessage): ChatTimelineSegment[] {
  const segments: ChatTimelineSegment[] = [];
  let pendingWork: ChatTimelineWorkItem[] = [];

  const flushWork = () => {
    if (pendingWork.length === 0) return;
    segments.push({
      type: 'work',
      id: `work:${pendingWork[0].id}`,
      items: pendingWork,
      isLive: false,
    });
    pendingWork = [];
  };

  const blocks = message.blocks ?? [];
  if (blocks.length > 0) {
    blocks.forEach((block, idx) => {
      const isLastBlock = idx === blocks.length - 1;
      if (block.type === 'thought') {
        if (block.text.trim().length === 0) return;
        pendingWork.push({
          type: 'thought',
          id: block.id,
          text: block.text,
          isStreaming: Boolean(message.isStreaming && isLastBlock),
        });
        return;
      }
      if (block.type === 'tool_call') {
        pendingWork.push({
          type: 'tool_call',
          id: block.id,
          toolCallId: block.toolCallId,
        });
        return;
      }
      flushWork();
      if (block.type === 'artifact') {
        segments.push({
          type: 'artifact',
          id: `artifact:${block.id}`,
          artifactId: block.artifactId,
        });
        return;
      }
      if (block.text) {
        segments.push({
          type: 'text',
          id: `text:${block.id}`,
          text: block.text,
        });
      }
    });
    flushWork();
  } else {
    if (message.thought && message.thought.trim().length > 0) {
      pendingWork.push({
        type: 'thought',
        id: 'thought',
        text: message.thought,
        isStreaming: Boolean(message.isStreaming),
      });
    }
    for (const tool of message.toolCalls ?? []) {
      pendingWork.push({
        type: 'tool_call',
        id: `tool:${tool.toolCallId}`,
        toolCallId: tool.toolCallId,
      });
    }
    flushWork();
    if (message.content) {
      segments.push({
        type: 'text',
        id: 'text:content',
        text: message.content,
      });
    }
  }

  const last = segments[segments.length - 1];
  if (last?.type === 'work' && message.isStreaming) {
    last.isLive = true;
  }

  return segments;
}
