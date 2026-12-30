import AppRoutes from './routes/Index';
import { AuthProvider } from './hooks/useAuth';
import { ThemeProvider } from './contexts/ThemeContext';
import ToastProvider from './components/common/ToastProvider';

export default function App(){
  return (
    <ThemeProvider>
      <AuthProvider>
        <ToastProvider >
          <main style={{ flex:1 }}>
            <AppRoutes />
          </main>
        </ToastProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}