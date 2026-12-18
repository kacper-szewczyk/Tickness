// Strings for the attendance screens, in their own `attendance` namespace. Only those lazily loaded screens import this
// module, so the strings stay out of the initial bundle, like the `mcp` namespace.
import { i18n } from './index'
import en from '../locales/attendance/en.json'
import es from '../locales/attendance/es.json'
import pl from '../locales/attendance/pl.json'
import type { AppLanguage } from './languages'

export const ATTENDANCE_NAMESPACE = 'attendance'

// Typed against the English catalog, so a language or a key missing here fails the type check.
const CATALOGS: Record<AppLanguage, typeof en> = { en, es, pl }

for (const [language, catalog] of Object.entries(CATALOGS)) {
  if (!i18n.hasResourceBundle(language, ATTENDANCE_NAMESPACE)) {
    i18n.addResourceBundle(language, ATTENDANCE_NAMESPACE, catalog)
  }
}
