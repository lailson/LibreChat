import type { TFile } from './types/files';
import type { TMessage } from './types';

export type ParentMessage = TMessage & { children: TMessage[]; depth: number };
export function buildTree({
  messages,
  fileMap,
}: {
  messages: (TMessage | undefined)[] | null;
  fileMap?: Record<string, TFile>;
}) {
  if (messages === null) {
    return null;
  }

  const messageMap: Record<string, ParentMessage> = {};
  const rootMessages: ParentMessage[] = [];
  const inOrder: ParentMessage[] = [];
  const childrenCount: Record<string, number> = {};

  messages.forEach((message) => {
    if (!message) {
      return;
    }
    const parentId = message.parentMessageId ?? '';
    childrenCount[parentId] = (childrenCount[parentId] || 0) + 1;

    const extendedMessage: ParentMessage = {
      ...message,
      children: [],
      depth: 0,
      siblingIndex: childrenCount[parentId] - 1,
    };

    if (message.files && fileMap) {
      extendedMessage.files = message.files.map((file) => fileMap[file.file_id ?? ''] ?? file);
    }

    messageMap[message.messageId] = extendedMessage;
    inOrder.push(extendedMessage);
  });

  // Two passes, not one. Linking during the first pass made a child whose
  // parent had not been SEEN yet into a root — and the messages arrive sorted
  // by createdAt, so any tie (bulk save, importers stamping a burst of
  // messages in one millisecond) could hand the tree a child before its
  // parent and fold the conversation: children became roots, in numbers that
  // grew with the tie. A root is now exactly a message whose parent is not in
  // the set, whatever order the list came in.
  inOrder.forEach((message) => {
    const parentMessage = messageMap[message.parentMessageId ?? ''];
    if (parentMessage) {
      parentMessage.children.push(message);
    } else {
      rootMessages.push(message);
    }
  });

  // Depth after linking: a child can be linked before its parent's own depth
  // is final (that is the tie case above), so depths come from a walk down
  // the finished tree instead of being read mid-link. The cast mirrors the
  // linking above: children hold what was pushed into them, ParentMessages.
  const stack: ParentMessage[] = [...rootMessages];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) {
      continue;
    }
    for (const child of node.children ?? ([] as TMessage[])) {
      const childNode = child as ParentMessage;
      childNode.depth = node.depth + 1;
      stack.push(childNode);
    }
  }

  return rootMessages;
}
