import './ui/style.css'
import { loadLanguage } from './i18n'
import { App } from './ui/app'

void loadLanguage().then(() => {
    const app = new App(document.getElementById('app')!)
    app.start()
    if (import.meta.env.DEV) Object.assign(window, { auroraApp: app })
})
