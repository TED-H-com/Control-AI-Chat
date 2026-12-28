// Keep paths and console search terms off the public URL, including on refresh.
const browser = window.history;
const params = new URL(window.location.href).searchParams;
export const language = /^(zh|ja)/i.exec(params.get('lang') || navigator.language)?.[0].toLowerCase() || 'en';
export const locale = language === 'zh' ? 'zh-TW' : language;
export const tr = (en,zh,ja) => ({en,zh,ja})[language];
const values = new Map([['app.locale.v1',locale]]);
export const storage = {
  getItem:key => values.get(key) ?? null,
  setItem:(key,value) => values.set(key,String(value)),
  removeItem:key => values.delete(key)
};
// Native history stores only an opaque id. A reload drops all demo paths and filters.
const routes = new Map();
const route = () => new URL(routes.get(browser.state?.demoId) || '/chat/welcome', 'https://demo.invalid');
const write = method => (state,title,path) => {
  const demoId = crypto.randomUUID();
  if(method==='replaceState')routes.delete(browser.state?.demoId);
  routes.set(demoId,path);
  browser[method]({...state,demoId}, title);
  window.dispatchEvent(new Event('demo-route'));
};
export const navigation = {
  get route(){return route()},
  history:{
    get state(){return browser.state},
    pushState:write('pushState'),
    replaceState:write('replaceState'),
    back:()=>browser.back()
  },
  storage
};
export function openScreen(path){
  navigation.history.pushState({},'',path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
navigation.history.replaceState({},'',params.has('admin')?'/admin':'/chat/welcome');
