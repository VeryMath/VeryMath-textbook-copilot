import type { Message, SkillRequest } from '../src/lib/types';

export function historyForRequest(messages: Message[], referenceIds?: string[]): SkillRequest['history'];
export function answerMode(request: SkillRequest): 'greeting' | 'answer' | 'agent';
