import { createApp } from 'vue'
import './design/fonts/fonts.css'
import './design/css/tokens.css'
import './design/css/brand.css'
import './design/css/base.css'
import './design/css/components.css'
import './design/css/motion.css'
import App from './App.vue'
import Account from './Account.vue'

createApp(new URLSearchParams(location.search).has('health') ? App : Account).mount('#app')
