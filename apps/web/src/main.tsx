import './compat'
import './configureZod'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { startTheme } from './theme'
import './tokens.css'
import './style.css'
import './shell.css'
import './form.css'
import './today.css'
import './plan.css'
import './goals.css'
import './team.css'
import './close.css'
import './settings.css'

startTheme()
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
