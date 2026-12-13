export interface InvestmentPlan {
  id: string;
  category: '24h' | '2day' | 'weekly';
  categoryLabel: string;
  durationLabel: string;
  capital: number;
  roi: number;
  durationHours: number;
}

export interface ActiveInvestment {
  id: string;
  planId: string;
  planLabel: string;
  category: '24h' | '2day' | 'weekly';
  capital: number;
  roi: number;
  startDate: string;
  endDate: string;
  durationHours: number;
  progress: number; // 0 to 100
  currentEarning: number;
  netPayout?: number;
  status: 'pending' | 'active' | 'completed' | 'claimed' | 'withdraw_pending' | 'withdraw_under_review';
  withdrawalFee?: number;
  withdrawalFeeCurrency?: 'TRX' | 'USDT' | 'BTC' | 'ETH';
  payoutWalletAddress?: string;
  screenshotUrl?: string | null;
}

export interface Transaction {
  id: string;
  username: string;
  type: 'deposit' | 'payout' | 'reinvest';
  amount: number;
  planLabel: string;
  timestamp: string;
  status: 'processed' | 'pending' | 'completed';
}

export interface CommunityComment {
  id: string;
  username: string;
  rank: 'Bronze' | 'Silver' | 'Gold' | 'Royal Elite' | 'VIP';
  avatarSeed: string;
  content: string;
  timestamp: string;
  likes: number;
  hasLiked?: boolean;
}

export type ChatThreadStatus = 'open' | 'resolved';
export type ChatSenderRole = 'user' | 'admin';

export interface ChatThread {
  id: string;
  user_id: string;
  user_email: string | null;
  status: ChatThreadStatus;
  last_message_preview: string | null;
  last_message_at: string;
  last_sender: ChatSenderRole | null;
  unread_by_user: number;
  unread_by_admin: number;
  created_at: string;
  updated_at: string;
}

export interface ChatMessage {
  id: string;
  thread_id: string;
  client_msg_id?: string | null;
  owner_user_id: string;
  sender_id?: string | null;
  sender_role: ChatSenderRole;
  topic?: string | null;
  body: string;
  attachment_path?: string | null;
  attachment_url?: string | null;
  created_at: string;
  read_at?: string | null;
  delivery_status?: 'sending' | 'sent' | 'failed';
}
