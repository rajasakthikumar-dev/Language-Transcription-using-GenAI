// Configuration for different environments
// Uses environment variables for deployment flexibility
const config = {
  development: {
    API_BASE: process.env.REACT_APP_API_BASE || 'http://localhost:10000/api',
    SOCKET_URL: process.env.REACT_APP_SOCKET_URL || 'http://localhost:10000'
  },
  production: {
    API_BASE: process.env.REACT_APP_API_BASE || 'https://video-call-pro.onrender.com/api',
    SOCKET_URL: process.env.REACT_APP_SOCKET_URL || 'https://video-call-pro.onrender.com'
  }
};

// Determine current environment
// Check for explicit environment variable first, then detect from hostname
const envFromVar = process.env.REACT_APP_ENV;
const isLocalhost = window.location.hostname === 'localhost' || 
                   window.location.hostname === '127.0.0.1';

const environment = envFromVar || (isLocalhost ? 'development' : 'production');

console.log('🌍 Environment:', environment);
console.log('🔗 Hostname:', window.location.hostname);
console.log('📡 API Base:', config[environment].API_BASE);
console.log('🔌 Socket URL:', config[environment].SOCKET_URL);

// Export current configuration
export const API_BASE = config[environment].API_BASE;
export const SOCKET_URL = config[environment].SOCKET_URL;

export default config[environment];