// Checks that the real TMS responds the way this app expects. Read-only apart from one test NDR in your sandbox.
//   node scripts/probe.js
import { TmsClient } from '../src/tms.js';

const show = (title, value) => console.log(`\n=== ${title} ===\n${JSON.stringify(value, null, 1)?.slice(0, 900)}`);

const key = process.env.TMS_API_KEY || (await TmsClient.createTenant('probe'));
const tms = new TmsClient(key);
show('list NDR', await tms.request('GET', '/v1/ndr?status=open&page=1&per_page=2'));
const made = await tms.createTestNdr({ reason_code: 'ADDRESS_ISSUE', language: 'en', customer_name: 'Probe' });
show('create test NDR', made);
const awb = made?.awb || made?.data?.awb || made?.ndr?.awb;
show('NDR by awb', await tms.request('GET', `/v1/ndr?awb=${awb}`));
show('shipment', await tms.getShipment(awb));
show('pincode 560038', await tms.request('GET', '/v1/pincodes/560038'));
show('pincode 000000', await tms.checkPincode('000000'));
show('re-attempt write', await tms.write(awb, 'reattempt', { date: nextDay(), slot: 'evening', note: 'probe' }, `probe-${awb}`));
show('shipment after write', await tms.getShipment(awb));

function nextDay() {
  const d = new Date(Date.now() + 330 * 60000 + 86400000);
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
