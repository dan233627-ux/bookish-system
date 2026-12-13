import { handleAdminLogin } from '../../server/adminAuth';

export const config = { runtime: 'nodejs' };

export default async function handler(req: any, res: any) {
  return handleAdminLogin(req, res);
}
