export type SrsRating = "again" | "hard" | "good" | "easy";
export type MasteryState = "new" | "learning" | "review" | "mastered";
export type VocabStudyMode = "flashcard" | "cloze" | "listening_spelling";
export type SrsQueueType = "due" | "weak" | "deck" | "all";

export interface SrsIntervalPreviews {
  again: string;
  hard: string;
  good: string;
  easy: string;
}

export interface VocabSrsMeta {
  easeFactor: number;
  intervalDays: number;
  correctStreak: number;
  lapses: number;
  mistakeCount: number;
  reviewCount: number;
  isMastered: boolean;
  isDue: boolean;
  isWeak: boolean;
  nextReviewAt: string | null;
  lastReviewed: string | null;
  intervalPreviews: SrsIntervalPreviews;
}

export interface RichVocabWord {
  id: string;
  wordId: string;
  setId?: string | null;
  setTitle?: string;
  deckTitle?: string;
  word: string;
  translationUz: string;
  definitionEn?: string;
  phonetic?: string;
  partOfSpeech?: string;
  exampleSentence?: string;
  collocations?: string[];
  synonyms?: string[];
  track?: string;
  examTrack?: string;
  level?: string;
  audioUrl?: string | null;
  masteryState: MasteryState;
  srs: VocabSrsMeta;
  // Backward-compatible aliases
  english?: string;
  uzbek?: string;
  definition?: string;
  pronunciation?: string;
  contextSentence?: string;
}

export interface SrsQueueResponse {
  queueType: SrsQueueType;
  totalCount: number;
  dueCount: number;
  weakCount: number;
  items: RichVocabWord[];
  distractorPool: {
    english: string[];
    uzbek: string[];
  };
}

export interface SrsReviewResult {
  wordId: string;
  rating: SrsRating;
  correct: boolean;
  masteryState: MasteryState;
  isMastered: boolean;
  newlyMastered: boolean;
  easeFactor: number;
  intervalDays: number;
  intervalLabel: string;
  correctStreak: number;
  lapses: number;
  mistakeCount: number;
  reviewCount: number;
  nextReviewAt: string | null;
  intervalPreviews: SrsIntervalPreviews;
  xpEarned: number;
}

export interface MasteryBreakdown {
  new: number;
  learning: number;
  review: number;
  mastered: number;
  total: number;
  masteredPercent: number;
}
