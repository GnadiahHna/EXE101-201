import AppRoutes from './routes/Index';
import { AuthProvider } from './hooks/useAuth';
import { ThemeProvider } from './contexts/ThemeContext';
import { SeasonalProvider } from './contexts/SeasonalContext';
import ToastProvider from './components/common/ToastProvider';
import SeasonalCanvas from './components/common/SeasonalCanvas';
import SeasonalToggleDock from './components/common/SeasonalToggleDock';

export default function App() {
  return (
    <ThemeProvider>
      <SeasonalProvider>
        <AuthProvider>
          <ToastProvider>
            <SeasonalCanvas />
            <main style={{ flex: 1 }}>
              <AppRoutes />
            </main>
            <SeasonalToggleDock />
          </ToastProvider>
        </AuthProvider>
      </SeasonalProvider>
    </ThemeProvider>
  );
}
