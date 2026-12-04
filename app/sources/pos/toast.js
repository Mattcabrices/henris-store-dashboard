// Real Toast reader: STUB. Fill in when Henri's provides read-only Toast API credentials (a Toast "Standard API access"
// or partner client with the orders:read scope, plus the Buckhead restaurant's external GUID).
//
// Shape it must follow (same as FakeToastReader):
//   auth:   POST {TOAST_API_HOST}/authentication/v1/authentication/login  {clientId, clientSecret, userAccessType:'TOAST_MACHINE_CLIENT'}
//           -> bearer token (cache until expiry; never log it)
//   orders: GET  {host}/orders/v2/ordersBulk?businessDate=YYYYMMDD&pageSize=100&page=N
//           header Toast-Restaurant-External-ID: <restaurant guid>
//   future: the same endpoint with startDate/endDate on promisedDate is not supported; Toast scheduled orders appear as
//           approvalStatus FUTURE on their *promised* business date, so read the next 8 business dates and keep
//           FUTURE / APPROVED / NEEDS_APPROVAL orders with a promisedDate. Confirm with Henri's Toast setup.
//   closed: a business date with zero orders AND the restaurant schedule closed (or the store marked closed) = closed.
// Credentials come only from environment variables loaded from a file only the service user can read. Never from code.
import { PosNotConfigured } from './interface.js';

export class ToastReader {
  name = 'Toast';
  constructor() {
    this.host = process.env.TOAST_API_HOST; this.restaurant = process.env.TOAST_RESTAURANT_GUID;
    this.ready = Boolean(this.host && this.restaurant && process.env.TOAST_CLIENT_ID && process.env.TOAST_CLIENT_SECRET);
  }
  #no() { throw new PosNotConfigured('Toast credentials are not set up yet (TOAST_API_HOST, TOAST_RESTAURANT_GUID, TOAST_CLIENT_ID, TOAST_CLIENT_SECRET).'); }
  async ordersForBusinessDate() { this.#no(); }
  async scheduledOrders() { this.#no(); }
  async isClosed() { this.#no(); }
}
