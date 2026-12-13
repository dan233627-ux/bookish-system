import { handleAdminGetMessages } from '../../../server/chatHandlers';

export const config = { runtime: 'nodejs' };

export default async function handler(req: any, res: any) {
  return handleAdminGetMessages(req, res);
}
