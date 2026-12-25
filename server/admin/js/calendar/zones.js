import { offset } from './time.js';

// I fusi orari come li legge una persona. Il browser conosce le regole, ma non i nomi italiani delle città: questi sono quelli di iPhone, dove cambiano dal nome del fuso.

/** @type {Record<string, string>} */
const CITIES = {
  'Africa/Addis_Ababa': 'Addis Abeba', 'Africa/Algiers': 'Algeri', 'Africa/Cairo': 'Il Cairo', 'Africa/Djibouti': 'Gibuti', 'Africa/El_Aaiun': 'El Ayun', 'Africa/Juba': 'Giuba',
  'Africa/Khartoum': 'Khartum', 'Africa/Lome': 'Lomé', 'Africa/Mogadishu': 'Mogadiscio', 'Africa/Ndjamena': 'N’Djamena', 'Africa/Sao_Tome': 'São Tomé', 'Africa/Tunis': 'Tunisi',
  'America/Araguaina': 'Araguaína', 'America/Argentina/Cordoba': 'Córdoba', 'America/Argentina/Rio_Gallegos': 'Río Gallegos', 'America/Argentina/Tucuman': 'Tucumán',
  'America/Asuncion': 'Asunción', 'America/Bahia_Banderas': 'Bahía de Banderas', 'America/Belem': 'Belém', 'America/Bogota': 'Bogotá', 'America/Cancun': 'Cancún', 'America/Cayenne': 'Caienna',
  'America/Ciudad_Juarez': 'Ciudad Juárez', 'America/Cuiaba': 'Cuiabá', 'America/Curacao': 'Curaçao', 'America/Eirunepe': 'Eirunepé', 'America/Godthab': 'Nuuk', 'America/Guadeloupe': 'Guadalupa',
  'America/Havana': 'L’Avana', 'America/Indiana/Knox': 'Knox, Indiana', 'America/Indiana/Marengo': 'Marengo, Indiana', 'America/Indiana/Petersburg': 'Petersburg, Indiana',
  'America/Indiana/Tell_City': 'Tell City, Indiana', 'America/Indiana/Vevay': 'Vevay, Indiana', 'America/Indiana/Vincennes': 'Vincennes, Indiana', 'America/Indiana/Winamac': 'Winamac, Indiana',
  'America/Jamaica': 'Giamaica', 'America/Kentucky/Monticello': 'Monticello, Kentucky', 'America/Lower_Princes': 'Lower Prince’s Quarter', 'America/Maceio': 'Maceió',
  'America/Martinique': 'Martinica', 'America/Mazatlan': 'Mazatlán', 'America/Merida': 'Mérida', 'America/Mexico_City': 'Città del Messico', 'America/Miquelon': 'Saint-Pierre',
  'America/Montreal': 'Toronto', 'America/Nipigon': 'Toronto', 'America/Noronha': 'Fernando de Noronha', 'America/North_Dakota/Beulah': 'Beulah, Dakota del nord',
  'America/North_Dakota/Center': 'Center, Dakota del nord', 'America/North_Dakota/New_Salem': 'New Salem, Dakota del nord', 'America/Pangnirtung': 'Iqaluit', 'America/Puerto_Rico': 'Portorico',
  'America/Rainy_River': 'Winnipeg', 'America/Santa_Isabel': 'Tijuana', 'America/Santarem': 'Santarém', 'America/Sao_Paulo': 'San Paolo', 'America/Scoresbysund': 'Ittoqqortoormiit',
  'America/Shiprock': 'Denver', 'America/St_Barthelemy': 'Saint-Barthélemy', 'America/St_Johns': 'St. John’s', 'America/St_Kitts': 'St. Kitts', 'America/St_Lucia': 'Santa Lucia',
  'America/St_Thomas': 'Saint Thomas', 'America/St_Vincent': 'Saint Vincent', 'America/Thunder_Bay': 'Toronto', 'America/Yellowknife': 'Edmonton', 'Antarctica/DumontDUrville': 'Dumont-d’Urville',
  'Antarctica/South_Pole': 'McMurdo', 'Antarctica/Syowa': 'Showa', 'Asia/Anadyr': 'Anadyr’', 'Asia/Aqtobe': 'Aqtöbe', 'Asia/Bahrain': 'Bahrein', 'Asia/Chita': 'Čita',
  'Asia/Choibalsan': 'Ulan Bator', 'Asia/Chongqing': 'Shanghai', 'Asia/Damascus': 'Damasco', 'Asia/Dhaka': 'Dacca', 'Asia/Famagusta': 'Famagosta', 'Asia/Harbin': 'Shanghai', 'Asia/Hovd': 'Khovd',
  'Asia/Jakarta': 'Giacarta', 'Asia/Jerusalem': 'Gerusalemme', 'Asia/Kashgar': 'Ürümqi', 'Asia/Katmandu': 'Kathmandu', 'Asia/Khandyga': 'Chandyga', 'Asia/Krasnoyarsk': 'Krasnojarsk',
  'Asia/Macau': 'Macao', 'Asia/Muscat': 'Mascate', 'Asia/Novokuznetsk': 'Novokuzneck', 'Asia/Riyadh': 'Riyad', 'Asia/Sakhalin': 'Sachalin', 'Asia/Samarkand': 'Samarcanda', 'Asia/Seoul': 'Seul',
  'Asia/Tehran': 'Teheran', 'Asia/Ulaanbaatar': 'Ulan Bator', 'Asia/Urumqi': 'Ürümqi', 'Asia/Ust-Nera': 'Ust’-Nera', 'Asia/Yakutsk': 'Jakutsk', 'Asia/Yangon': 'Rangoon',
  'Asia/Yekaterinburg': 'Ekaterinburg', 'Atlantic/Azores': 'Azzorre', 'Atlantic/Canary': 'Canarie', 'Atlantic/Cape_Verde': 'Capo Verde', 'Atlantic/Faroe': 'Isole Fær Øer',
  'Atlantic/Reykjavik': 'Reykjavík', 'Atlantic/South_Georgia': 'Georgia del Sud', 'Atlantic/St_Helena': 'Sant’Elena', 'Australia/Currie': 'Hobart', 'Europe/Athens': 'Atene',
  'Europe/Belgrade': 'Belgrado', 'Europe/Berlin': 'Berlino', 'Europe/Brussels': 'Bruxelles', 'Europe/Bucharest': 'Bucarest', 'Europe/Busingen': 'Büsingen', 'Europe/Chisinau': 'Chișinău',
  'Europe/Copenhagen': 'Copenaghen', 'Europe/Dublin': 'Dublino', 'Europe/Gibraltar': 'Gibilterra', 'Europe/Isle_of_Man': 'Isola di Man', 'Europe/Kyiv': 'Kiev', 'Europe/Lisbon': 'Lisbona',
  'Europe/Ljubljana': 'Lubiana', 'Europe/London': 'Londra', 'Europe/Luxembourg': 'Lussemburgo', 'Europe/Moscow': 'Mosca', 'Europe/Paris': 'Parigi', 'Europe/Prague': 'Praga',
  'Europe/Rome': 'Roma', 'Europe/Simferopol': 'Sinferopoli', 'Europe/Stockholm': 'Stoccolma', 'Europe/Tirane': 'Tirana', 'Europe/Uzhgorod': 'Kiev', 'Europe/Vatican': 'Città del Vaticano',
  'Europe/Warsaw': 'Varsavia', 'Europe/Zagreb': 'Zagabria', 'Europe/Zaporozhye': 'Kiev', 'Europe/Zurich': 'Zurigo', 'Indian/Comoro': 'Comore', 'Indian/Mahe': 'Mahé', 'Indian/Maldives': 'Maldive',
  'Indian/Reunion': 'La Riunione', 'Pacific/Easter': 'Pasqua', 'Pacific/Enderbury': 'Canton', 'Pacific/Fiji': 'Figi', 'Pacific/Galapagos': 'Galápagos', 'Pacific/Johnston': 'Honolulu',
  'Pacific/Kanton': 'Canton', 'Pacific/Marquesas': 'Marchesi', 'Pacific/Noumea': 'Nouméa', 'Pacific/Ponape': 'Pohnpei', 'Pacific/Truk': 'Chuuk', 'Pacific/Wallis': 'Wallis & Futuna',
};

/** "Roma", "New York". */
export const cityOf = (/** @type {string} */ tz) => CITIES[tz] ?? tz.slice(tz.lastIndexOf('/') + 1).replaceAll('_', ' ');

/** "GMT+1", "GMT−3:30": cambia con l'ora legale, quindi si chiede per un istante. */
export function gmt(/** @type {string} */ tz, /** @type {number} */ at) {
  const minutes = Math.round(offset(tz, at) / 60_000);
  const [hours, rest] = [Math.floor(Math.abs(minutes) / 60), Math.abs(minutes) % 60];
  return minutes === 0 ? 'GMT' : `GMT${minutes < 0 ? '−' : '+'}${hours}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`;
}

/** Tutti i fusi che conosce il browser, in ordine di città. */
export const zones = () => Intl.supportedValuesOf('timeZone').map((tz) => ({ tz, city: cityOf(tz) })).sort((a, b) => a.city.localeCompare(b.city, 'it'));
