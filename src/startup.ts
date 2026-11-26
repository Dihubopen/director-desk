import { mountLocalization } from './i18n/dom.ts';
import { t } from './i18n/locale.ts';
import { showStartupError } from './ui/startup-error.ts';

// Language and failure recovery must not depend on a working graphics context.
const embedQuery = new URLSearchParams(window.location.search);
if (embedQuery.get('embed') === '1') {
    document.documentElement.dataset.embed = '1';
    if (embedQuery.get('theme') === 'light') document.documentElement.dataset.theme = 'light';
}
mountLocalization();
document.title = t('导演台');
void import('./main.ts').catch(showStartupError);
