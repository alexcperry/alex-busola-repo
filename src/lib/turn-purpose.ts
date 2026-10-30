import type { TurnPurpose } from '@/lib/contract';

/**
 * Admit only unmistakable whole-turn conversation acts here. This is not a
 * general language classifier: unrecognized or mixed requests keep the existing
 * search/refinement path. In particular, "No, Paris instead" is a refinement.
 */
export function classifyTurnPurpose(text: string): Exclude<TurnPurpose, 'clarification'> {
  const normalized = text.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').replace(/[.!?]+$/, '').trim();
  const greeting = /^(?:hello|hi|hey|good morning|good afternoon|good evening)(?:[ ,]+busola)?(?=$|[\s,.!?:])[\s,.!?:]*/;
  const remainder = normalized.replace(greeting, '');
  if ((remainder !== normalized && /^(?:|there|how are you(?: doing)?)$/.test(remainder)) || /^how are you(?: doing)?$/.test(normalized)) {
    return 'greeting';
  }
  // A greeting can precede a meta question or an actionable request. Classify
  // the remainder, never discard it just because the turn started with Hello.
  const content = remainder || normalized;
  if (/^(?:please )?(?:stop(?: searching| the search| this search)?|cancel(?: the search| this search)?|(?:do not|don't) search(?: again)?|no(?:,? (?:thanks|thank you))?)$/.test(content) ||
      /^(?:i|we) (?:do not|don't) want (?:any |the |those )?(?:hotels?|flights?|transfers?|activities|cruises?|yachts?|private jets?|helicopters?|car rentals?|ground transport|that|this|these options|those options)$/.test(content)) {
    return 'stop';
  }
  if (/^(?:thanks(?: a lot)?|thank you(?: very much)?)(?:,? busola)?$/.test(content)) {
    return 'acknowledgment';
  }
  if (/^(?:what can you (?:do|help (?:me|us) with)|how (?:does this|do you) work|what do you do|what is busola|(?:can|could) you help (?:me|us)|help(?: me)?)$/.test(content) ||
      /^(?:please )?explain how you can help(?: (?:me|us))?(?: in (?:one|two|three|four|five|\d{1,2}) sentences?)?$/.test(content)) {
    return 'help';
  }
  if (/^(?:why are you(?: still)? repeating (?:yourself|that|the same (?:answer|thing))|you keep repeating yourself|(?:that|this|your answer|your reply) (?:is|was) (?:not what i asked|irrelevant|unhelpful|wrong)|(?:that's|this is) not what i asked|you (?:did not|didn't) answer my question)$/.test(content)) {
    return 'feedback';
  }
  if (/^(?:tell me more about (?:(?:that|this)(?: option| recommendation)?|the (?:first|second|third|fourth|fifth|last|other) (?:option|recommendation))|why (?:did|do) you (?:recommend|suggest|pick|choose) (?:that|this)(?: option| recommendation)?|what do you mean(?: by that)?)$/.test(content)) {
    return 'discussion';
  }
  return 'search';
}

/** Useful fallback without pretending a new supplier search has happened. */
export function conversationFallback(purpose: Exclude<TurnPurpose, 'search' | 'clarification'>): string {
  switch (purpose) {
    case 'greeting': return 'Hello. What trip would you like help planning?';
    case 'help': return 'I can help you explore travel options and refine a trip. What would you like to find, and where?';
    case 'feedback': return 'I have not started another search. What did I misunderstand or leave unanswered?';
    case 'discussion': return 'Please tell me the option name or detail you would like explained. I have not run a new search.';
    case 'stop': return 'Understood. I have not run another search.';
    case 'acknowledgment': return 'You are welcome. I am here when you need more help with your trip.';
  }
}
