import type {
  ContentReviewOptions as SharedContentReviewOptions,
  RememberedChoice as SharedRememberedChoice,
  ReviewedPieces as SharedReviewedPieces,
  ReviewedText as SharedReviewedText,
  ReviewPiece as SharedReviewPiece,
  ReviewPlace as SharedReviewPlace,
} from '../../../../core/src/approvals/content-review.ts';

/** Backward-compatible Bridge names for the shared browser-safe review layer. */
export type ContentReviewOptions = SharedContentReviewOptions;
export type RememberedChoice = SharedRememberedChoice;
export type ReviewedPieces = SharedReviewedPieces;
export type ReviewedText = SharedReviewedText;
export type ReviewPiece = SharedReviewPiece;
export type ReviewPlace = SharedReviewPlace;
