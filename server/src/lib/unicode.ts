export type NormalizationForm='NFC'|'NFD'|'NFKC'|'NFKD';
// The halfwidth katakana sound marks U+FF9E and U+FF9F are letters, but the compatibility forms turn them
// into combining marks, so they count as marks here.
const SAFE_LENGTH=1024,MAX_RUN=30,LONG_RUN=/[\p{M}\uff9e\uff9f]{31,}/u,MARK=/[\p{M}\uff9e\uff9f]/u;

/**
 * Unicode normalization that stays linear on text a client controls. Ordering one run of combining
 * marks costs quadratic time in the run's length (seconds for 100,000 marks), so text holding a run
 * of more than 30 marks, the Stream-Safe Text Format limit of UAX #15, is normalized in pieces cut
 * inside those runs. Short text and text without such a run is normalized whole, as before.
 */
export function normalizeBounded(text:string,form:NormalizationForm):string {
  if(text.length<=SAFE_LENGTH||!LONG_RUN.test(text))return text.normalize(form);
  let result='',start=0,offset=0,run=0;
  for(const point of text){
    if(!MARK.test(point))run=0;
    else if(++run>MAX_RUN){result+=text.slice(start,offset).normalize(form);start=offset;run=1}
    offset+=point.length;
  }
  return result+text.slice(start).normalize(form);
}
