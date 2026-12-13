import { handleAdminSession } from '../../server/adminAuth';

export const config = { runtime: 'nodejs' };

export default async function handler(req: any, res: any) {
  return handleAdminSession(req, res);
}
