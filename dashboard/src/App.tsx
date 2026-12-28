import { Navigate, Route, Routes } from 'react-router';
import { lazy, Suspense } from 'react';
import type { ReactNode } from 'react';
import { useAuth } from './auth';
import { Layout } from './components/Layout';
import { Login } from './pages/Login';
import { Signup } from './pages/Signup';
import { Overview } from './pages/Overview';
import { Keys } from './pages/Keys';
import { Webhooks } from './pages/Webhooks';
import { Team } from './pages/Team';
import { Billing } from './pages/Billing';
import { Videos } from './pages/Videos';
import { VideoDetail } from './pages/VideoDetail';
import { Embed } from './pages/Embed';
import { Live } from './pages/Live';
import { Studio } from './pages/Studio';
import { Buckets } from './pages/Buckets';
import { BucketFiles } from './pages/BucketFiles';
import { Upload } from './pages/Upload';
import { ForgotPassword, JoinTeam, ResetPassword, VerifyEmail } from './pages/EmailLinks';
import { UploadProvider } from './upload';

const Home = lazy(() => import('./home/Home'));   // the public page: people inside the dashboard never download it

// Pages for logged-in people only
function RequireLogin({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  return session ? <>{children}</> : <Navigate to="/login" replace />;
}

// Login/Signup: if already logged in, go to the dashboard
function GuestOnly({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  return session ? <Navigate to="/dashboard" replace /> : <>{children}</>;
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Suspense fallback={null}><Home /></Suspense>} />
      <Route path="/embed/:cloud/:publicId" element={<Embed />} />
      <Route path="/login" element={<GuestOnly><Login /></GuestOnly>} />
      <Route path="/signup" element={<GuestOnly><Signup /></GuestOnly>} />

      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/join" element={<JoinTeam />} />
      <Route path="/verify-email" element={<VerifyEmail />} />

      <Route element={<RequireLogin><UploadProvider><Layout /></UploadProvider></RequireLogin>}>
        <Route path="/dashboard" element={<Overview />} />
        <Route path="/upload" element={<Upload />} />
        <Route path="/buckets" element={<Buckets />} />
        <Route path="/buckets/:name" element={<BucketFiles />} />
        <Route path="/live" element={<Live />} />
        <Route path="/live/:id" element={<Studio />} />
        <Route path="/videos" element={<Videos />} />
        <Route path="/videos/:publicId" element={<VideoDetail />} />
        <Route path="/billing" element={<Billing />} />
        <Route path="/webhooks" element={<Webhooks />} />
        <Route path="/team" element={<Team />} />
        <Route path="/keys" element={<Keys />} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}