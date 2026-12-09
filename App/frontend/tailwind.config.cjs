module.exports = {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        void: '#05070C',
        panel: '#0B1018',
        elevated: '#101823',
        grid: '#13202E',
        neon: { yellow: '#FCEE0A', cyan: '#00F0FF', magenta: '#FF003C', green: '#39FF14' },
        amber: '#FFB000',
        primary: '#E6F1FF',
        dim: '#5A6B7B',
        muted: '#33465A'
      },
      fontFamily: {
        hud: ['"Chakra Petch"', 'Rajdhani', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"Share Tech Mono"', 'monospace'],
        body: ['Rajdhani', 'sans-serif']
      },
      boxShadow: {
        'glow-cyan': '0 0 24px rgba(0,240,255,.15)',
        'glow-yellow': '0 0 24px rgba(252,238,10,.20)',
        'glow-magenta': '0 0 24px rgba(255,0,60,.25)'
      },
      keyframes: {
        glitch: {
          '0%,100%': { transform: 'translate(0)' },
          '20%': { transform: 'translate(-2px,1px)' },
          '40%': { transform: 'translate(2px,-1px)' },
          '60%': { transform: 'translate(-1px,-2px)' },
          '80%': { transform: 'translate(1px,2px)' }
        },
        scan: { '0%': { transform: 'translateY(-100%)' }, '100%': { transform: 'translateY(100%)' } }
      },
      animation: {
        glitch: 'glitch 220ms steps(2) infinite',
        scan: 'scan 4s linear infinite'
      }
    }
  },
  plugins: []
};
