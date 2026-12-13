import { handleAdminReply } from '../../../server/chatHandlers';

export const config = { runtime: 'nodejs' };

export default async function handler(req: any, res: any) {
  return handleAdminReply(req, res);
}
