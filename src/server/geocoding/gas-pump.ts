/**
 * Is this "gas" listing a pump a rider can fill up at? The open map data files
 * heating-oil dealers, truck scales, fleet card yards and chargers under the
 * same type, and sending someone low on gas to one of those is worse than
 * saying nothing. So a listing counts only when its sign or its name says pump;
 * a doubtful one is left out, which can only make a dry stretch look longer.
 */

const NEVER = /\b(?:terminals?|depots?|bulk|refinery|cat scale|bitcoin|atm|charging|supercharger|cng|lng|hydrogen|propane|heat|heating|hvac|plumbing|fuel oils?|natural gas(?:es)?|oil (?:and|&) gas|gas distribution|resources|fleet|pacific pride|cardlock|yacht|marina|dock|jet|aviation|logistics|headquarters|fire company|maintenance|outfitters|dealer)\b/i;
const SIGNS = /\b(?:sunoco|exxon(?:mobil)?|mobil|shell|bp|amoco|gulf|citgo|lukoil|valero|conoco|phillips 66|marathon|getty|texaco|chevron|hess|speedway|sheetz|wawa|7-eleven|getgo|raceway|bolla|certified|sinclair|royal farms|turkey hill|rutter'?s|quick ?chek|costco|bj'?s|love'?s|pilot|flying j|ta express|travelcenters|stewart'?s|cumberland farms|kwik[ -]?fill?|fas ?trac|delta|liberty|crown|xtra ?mart|global|par mar|cogo'?s|clark|quickway|on the run|petro stopping|landhope|country fair|united refining|irving|dash in|76)\b/i;
const SAYS_PUMP = /\b(?:gas|gasoline|gas ?land|fuels?|petrol|gasolina|stations?|stn|(?:mini ?|food ?)?marts?|market|(?:truck ?)?stop|(?:c-|country |general )store|convenience|supermart|food (?:store|shop)|(?:truck|service) plaza|pantry|e?xpress|travel (?:plaza|center))\b/i;

export function isGasPump({ name, brand, what }: { readonly name: string; readonly brand: string; readonly what: string }): boolean {
  if (NEVER.test(name) || what === "Fuel dock" || /(?:fuel|oil)[ _-](?:terminal|depot)/i.test(what)) return false;
  return brand !== "" || SIGNS.test(name) || SAYS_PUMP.test(name);
}
