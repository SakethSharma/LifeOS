/**
 * A credit card the user registered in Settings. Only its name and credit
 * limit are entered: what is owed on it is never typed in, it is worked out
 * from the card transactions recorded in LifeOS (see credit-card.util.ts).
 */
export interface CreditCard {
  id: string;
  /** e.g. "HDFC Millennia". Unique per user (case and spacing ignored). */
  name: string;
  /** Total credit limit, in the display currency. Greater than 0. */
  creditLimit: number;
  /**
   * Set when the user deleted a card that has transaction history: the card
   * is hidden from new transactions, but its history and figures stay.
   */
  archived?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreditCardInput {
  name: string;
  creditLimit: number | null;
}
