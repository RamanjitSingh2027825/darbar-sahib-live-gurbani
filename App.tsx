import React from 'react';
import Header from './components/Header';
import AudioPlayer from './components/AudioPlayer';
import { ThemeProvider, useTheme } from './contexts/ThemeContext';
import { useSettings } from './services/settings';

const AppContent: React.FC = () => {
  const { theme } = useTheme();
  const [settings] = useSettings();

  return (
    <div className={`app-height w-full relative overflow-hidden transition-colors duration-700 ${theme.colors.appBg} ${theme.colors.textMain}`}>
      
      {/* 1. Base Background Image (Slightly visible). Skipped in low-data mode. */}
      {!settings.lowDataMode && <div 
        className={`absolute inset-0 z-0 transition-opacity duration-1000 ${theme.type === 'light' ? 'opacity-[0.03]' : 'opacity-[0.15]'}`}
        style={{
            backgroundImage: `url('https://images.unsplash.com/photo-1564101169894-2c2d1a74523f?q=60&w=1200&auto=format&fit=crop')`, 
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            // No CSS filter here: a full-screen blur/grayscale filter is re-rasterised on
            // every frame and made low-end phones stutter.
        }}
      />}
      

      {/* 3. Gradient Tint */}
      <div className={`absolute inset-0 z-0 bg-gradient-to-b from-transparent via-${theme.colors.appBg.split('-')[1]}/50 to-${theme.colors.appBg.split('-')[1]} pointer-events-none`} />

      <div className="relative z-10 flex flex-col h-full w-full">
        <div className="shrink-0">
            <Header />
        </div>

        <main className="flex-1 overflow-y-auto overflow-x-hidden w-full flex flex-col">
          {/* my-auto centers when there is room but never clips the top on short screens */}
          <div className="w-full mx-auto my-auto px-3 sm:px-4 py-3 flex flex-col items-center">
            <AudioPlayer />
          </div>
        </main>

        <footer className={`shrink-0 pt-2 pb-safe text-center text-[10px] uppercase tracking-widest opacity-40 ${theme.colors.textMain}`}>
            <p>Darbar Sahib Live Viewer</p>
        </footer>
      </div>
    </div>
  );
};

const App: React.FC = () => {
  return (
    <ThemeProvider>
      <AppContent />
    </ThemeProvider>
  );
};

export default App;