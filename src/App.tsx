import React, { Suspense, lazy, useEffect } from "react";
import { App as AntdApp, ConfigProvider } from "antd";
import { BrowserRouter, Routes, Route, useLocation } from "react-router-dom";
import { AuthProvider } from "./contexts/AuthContext";
import { PlayerProvider } from "./features/player/PlayerProvider";
import { ConfirmProvider } from "./components/ConfirmDialog";
import { bindAntdFeedback } from "./lib/notify";
import { NavBar } from "./components/NavBar";
import "./App.css";
import { ThemeProvider, useTheme } from "./contexts/ThemeContext";
import { ProtectedRoute } from "./components/ProtectedRoute";

const lazyNamed = <T extends Record<string, React.ComponentType<any>>>(
  loader: () => Promise<T>,
  name: keyof T,
) => lazy(() => loader().then((m) => ({ default: m[name] })));

const GalaxyBackground = lazy(() => import("./components/GalaxyBackground"));
const HomePage = lazyNamed(() => import("./pages/HomePage"), "HomePage");
const LoginPage = lazyNamed(() => import("./pages/LoginPage"), "LoginPage");
const RelaxPage = lazyNamed(() => import("./pages/RelaxPage"), "RelaxPage");
const MusicPage = lazyNamed(() => import("./pages/music/MusicPage"), "MusicPage");
const SecretPage = lazyNamed(() => import("./pages/SecretPage"), "SecretPage");
const HistoryPage = lazyNamed(() => import("./pages/HistoryPage"), "HistoryPage");
const BlankPage = lazyNamed(() => import("./pages/BlankPage"), "BlankPage");
const MapPage = lazyNamed(() => import("./pages/map/MapPage"), "MapPage");
const PhotoboothPage = lazyNamed(() => import("./pages/PhotoboothPage"), "PhotoboothPage");
const WorkPage = lazyNamed(() => import("./pages/work/WorkPage"), "WorkPage");
const AsciiPage = lazyNamed(() => import("./pages/ascii/AsciiPage"), "AsciiPage");
const World3DPage = lazyNamed(() => import("./pages/world3d/World3DPage"), "World3DPage");
const SharedPlacesPage = lazyNamed(() => import("./pages/SharedPlacesPage"), "SharedPlacesPage");
const SharedAlbumPage = lazyNamed(() => import("./pages/SharedAlbumPage"), "SharedAlbumPage");
const ProfilePage = lazyNamed(() => import("./pages/ProfilePage"), "ProfilePage");

function AppBody() {
  const location = useLocation();
  const is3DMode = location.pathname === "/3d";
  const hideGalaxy =
    location.pathname === "/work" || location.pathname === "/ascii" || is3DMode;
  return (
    <>
      {!hideGalaxy && (
        <Suspense fallback={null}>
          <GalaxyBackground />
        </Suspense>
      )}
      {!is3DMode && <NavBar />}
      <main className="app-content">
        <Suspense fallback={<div style={{ minHeight: "60vh" }} />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/profile" element={<ProtectedRoute><ProfilePage /></ProtectedRoute>} />
            <Route path="/relax" element={<RelaxPage />} />
            <Route path="/music" element={<MusicPage />} />
            <Route path="/secret" element={<SecretPage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/map" element={<MapPage />} />
            <Route path="/blank" element={<BlankPage />} />
            <Route path="/photobooth" element={<PhotoboothPage />} />
            <Route path="/work" element={<WorkPage />} />
            <Route path="/ascii" element={<AsciiPage />} />
            <Route path="/3d" element={<World3DPage />} />
            <Route path="/share/album/:token" element={<SharedAlbumPage />} />
            <Route path="/share/places/:token" element={<SharedPlacesPage />} />
          </Routes>
        </Suspense>
      </main>
    </>
  );
}

function AntdFeedbackBridge() {
  const { notification, message } = AntdApp.useApp();
  useEffect(() => {
    bindAntdFeedback(notification, message);
  }, [notification, message]);
  return null;
}

function ThemedApp() {
  const { theme } = useTheme();
  return (
    <ConfigProvider theme={theme.antd}>
      <AntdApp>
        <AntdFeedbackBridge />
        {/* ConfirmProvider wraps everything so useConfirm() works from any
            page — it replaces window.confirm() with a themed dialog. See
            components/ConfirmDialog.tsx. */}
        <ConfirmProvider>
          <AuthProvider>
            {/* PlayerProvider wraps everything (like app.py's top-level
                render_now_playing_drawer() call) so the widget floats over
                whatever page is showing, and any page can call usePlayer().loadQueue(...)
                once the Music page is ported. */}
            <PlayerProvider>
              <BrowserRouter>
                <AppBody />
              </BrowserRouter>
            </PlayerProvider>
          </AuthProvider>
        </ConfirmProvider>
      </AntdApp>
    </ConfigProvider>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <ThemedApp />
    </ThemeProvider>
  );
}