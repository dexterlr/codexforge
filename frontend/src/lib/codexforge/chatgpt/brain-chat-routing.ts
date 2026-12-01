export type { JarvisChatBrainDecision as BrainChatDecision } from "../jarvis-chat/jarvis-chat-types";

export type BrainChatTurn = Readonly<{
  question: string;
  turnKey: string;
  hasConversationContext: boolean;
  localOnly?: boolean;
  recovering?: boolean;
}>;
