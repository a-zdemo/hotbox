import { apiFetch } from './lib/api';
import { capturePaymentReturn } from './lib/hostedCheckout';
import PaymentRecovery from './components/PaymentRecovery';
import React, { useState, useEffect, useRef } from 'react';
import {
  Package, MapPin, ShieldCheck, QrCode, Search,
  Plus, CheckCircle2, AlertTriangle, ArrowRight, Wallet, Users, Store, Bike, Loader2
} from 'lucide-react';

import Sidebar from './components/Sidebar';
import TopHeader from './components/TopHeader';
const DashboardOverview = React.lazy(() => import('./components/DashboardOverview'));
const OperationsTower = React.lazy(() => import('./components/OperationsTower'));
const VerificationQueue = React.lazy(() => import('./components/VerificationQueue'));
const EnterprisePortal = React.lazy(() => import('./components/EnterprisePortal'));
const CustodyScanner = React.lazy(() => import('./components/CustodyScanner'));
const CustomerDashboard = React.lazy(() => import('./components/CustomerDashboard'));
const ShipmentTracker = React.lazy(() => import('./components/ShipmentTracker'));
const BookingModal = React.lazy(() => import('./components/BookingModal'));
import AuthScreen from './components/AuthScreen';
import RbacGuard from './components/RbacGuard';
import { isRoleAuthorizedForPortal, allowedOperationsNavForRole, resolveRestoredPortal } from './lib/portals';
const ShipmentDossierModal = React.lazy(() => import('./components/ShipmentDossierModal'));
const ShipmentManagement = React.lazy(() => import('./components/ShipmentManagement'));
const RiderManagement = React.lazy(() => import('./components/RiderManagement'));
const HubManagement = React.lazy(() => import('./components/HubManagement'));
const HubApplicationsPanel = React.lazy(() => import('./components/operations/HubApplicationsPanel'));
const RiderApplicationsPanel = React.lazy(() => import('./components/operations/RiderApplicationsPanel'));
const TeamPanel = React.lazy(() => import('./components/operations/TeamPanel'));
const GroundTruthQueue = React.lazy(() => import('./components/operations/GroundTruthQueue'));
const PostcodeManagement = React.lazy(() => import('./components/PostcodeManagement'));
const ExceptionManagement = React.lazy(() => import('./components/ExceptionManagement'));
const ReportsManagement = React.lazy(() => import('./components/ReportsManagement'));
const AuditLogManagement = React.lazy(() => import('./components/AuditLogManagement'));
const LegacyBoxLinkManagement = React.lazy(() => import('./components/LegacyBoxLinkManagement'));
const SettingsManagement = React.lazy(() => import('./components/SettingsManagement'));
const HubStationConsole = React.lazy(() => import('./components/HubStationConsole'));
const RiderRadarConsole = React.lazy(() => import('./components/RiderRadarConsole'));

const DEFAULT_PORTAL_NAVS = {
  operations: 'overview',
  enterprise: 'dashboard',
  customer: 'nearby_hubs',
  hub_owner: 'hub_overview',
  rider: 'radar'
};

export default function App() {
  // Master Surface Selection: 'operations' | 'enterprise' | 'customer' | 'hub_owner' | 'rider'
  const [activePortal, setActivePortal] = useState(() => {
    try {
      const urlPortal = new URLSearchParams(window.location.search).get('portal');
      if (urlPortal && ['operations', 'enterprise', 'customer', 'hub_owner', 'rider'].includes(urlPortal)) return urlPortal;
      const saved = localStorage.getItem('hotbox_active_portal');
      if (saved && ['operations', 'enterprise', 'customer', 'hub_owner', 'rider'].includes(saved)) return saved;
    } catch (e) {}
    return 'customer';
  });
  const [activeNav, setActiveNav] = useState(() => {
    try {
      const urlNav = new URLSearchParams(window.location.search).get('nav');
      if (urlNav) return urlNav;
      const urlPortal = new URLSearchParams(window.location.search).get('portal');
      const p = urlPortal || localStorage.getItem('hotbox_active_portal') || 'customer';
      return DEFAULT_PORTAL_NAVS[p] || 'nearby_hubs';
    } catch (e) {}
    return 'nearby_hubs';
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [dossierTrackingCode, setDossierTrackingCode] = useState(null);
  const [isDossierOpen, setIsDossierOpen] = useState(false);

  const handleGlobalSearch = (query) => {
    if (!query) return;
    setDossierTrackingCode(query.trim());
    setIsDossierOpen(true);
  };

  const handlePortalChange = (portalId) => {
    setActivePortal(portalId);
    setActiveNav(DEFAULT_PORTAL_NAVS[portalId] || 'overview');
    try {
      localStorage.setItem('hotbox_active_portal', portalId);
    } catch (e) {}
  };

  // Authentication State
  const [currentUser, setCurrentUser] = useState(null);
  const [isRestoringSession, setIsRestoringSession] = useState(true);
  const [restoreError, setRestoreError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const [resetToken] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('reset') || '';
    } catch (e) {
      return '';
    }
  });

  const [walletBalance, setWalletBalance] = useState(0);
  const [isBookingOpen, setIsBookingOpen] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [toast, setToast] = useState(null);

  // Customer Map & Hub Data
  const [postcode, setPostcode] = useState('FC-01-A03-FK-01');
  const [coords, setCoords] = useState({ lat: 9.0772, lng: 7.4990 });
  const [hubs, setHubs] = useState([]);
  const [selectedHub, setSelectedHub] = useState(null);

  // Rider Radar Jobs
  const [radarJobs, setRadarJobs] = useState([]);

  const fetchHubs = async () => {
    try {
      const res = await apiFetch(`/api/v1/hubs/nearby?lat=${coords.lat}&lng=${coords.lng}&postcode=${postcode}&radius=20`);
      const data = await res.json();
      if (Array.isArray(data.hubs)) {
        setHubs(data.hubs);
        if (data.hubs.length > 0 && !selectedHub) {
          setSelectedHub(data.hubs[0]);
        }
      }
    } catch (err) {
      console.error('Failed to load hubs:', err);
    }
  };

  const fetchRiderData = async () => {
    try {
      const jobsRes = await apiFetch('/api/v1/riders/radar/jobs', {
        headers: {}
      });
      const jobsData = await jobsRes.json();
      setRadarJobs(jobsData.jobs || []);
    } catch (err) {
      console.error('Rider data error:', err);
    }
  };

  useEffect(() => {
    if (!currentUser) return;
    fetchHubs();
    if (activePortal === 'rider') fetchRiderData();
  }, [coords, activePortal, currentUser]);

  // Restricted operations roles land on the first screen they are allowed to
  // see, on both fresh sign-in and stored-session restore.
  useEffect(() => {
    const allowedNav = allowedOperationsNavForRole(currentUser?.role);
    if (!allowedNav || activePortal !== 'operations') return;
    if (!allowedNav.includes(activeNav)) {
      setActiveNav(allowedNav[0]);
    }
  }, [currentUser, activePortal, activeNav]);

  const showToast = (message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  };

  useEffect(() => {
    const controller = new AbortController();
    capturePaymentReturn();
    // Remove legacy credentials once. The session cookie is managed by the server.
    try {
      localStorage.removeItem('hotbox_token');
      localStorage.removeItem('hotbox_user');
    } catch { /* Storage may be disabled. */ }
    async function restore() {
      try {
        const res = await apiFetch('/api/v1/auth/me', { signal: controller.signal });
        if (res.status === 401) return;
        if (!res.ok) throw new Error('Session unavailable');
        const { user, wallet } = await res.json();
        if (controller.signal.aborted) return;
        if (!user?.id) throw new Error('Incomplete session');
        setCurrentUser(user);
        setWalletBalance(wallet?.balance ?? 0);
        reconcileRestoredPortal(user);
      } catch {
        if (!controller.signal.aborted) setRestoreError(true);
      } finally {
        if (!controller.signal.aborted) setIsRestoringSession(false);
      }
    }
    restore();
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    const expired = () => { setCurrentUser(null); setWalletBalance(0); };
    window.addEventListener('hotbox:unauthorized', expired);
    return () => window.removeEventListener('hotbox:unauthorized', expired);
  }, []);

  // A stored portal can outlive the session that chose it (a customer whose
  // browser still has "rider" saved, for example). On restore, fall back to
  // the user's own portal when the saved one is not authorized for them.
  const reconcileRestoredPortal = (user) => {
    let savedPortal = null;
    try {
      savedPortal = localStorage.getItem('hotbox_active_portal');
    } catch (e) {}
    const portal = resolveRestoredPortal({ role: user.role, portal: user.portal, savedPortal });
    setActivePortal(portal);
    setActiveNav(DEFAULT_PORTAL_NAVS[portal] || 'overview');
    if (user.role === 'compliance_officer') setActiveNav('verification');
  };

  const handleAuthenticated = (user) => {
    setCurrentUser(user);
    const portal = user.portal || 'customer';
    setActivePortal(portal);
    setActiveNav(DEFAULT_PORTAL_NAVS[portal] || 'overview');
    if (user.role === 'compliance_officer') setActiveNav('verification');
    try {
      localStorage.setItem('hotbox_active_portal', portal);
    } catch (e) {}
    showToast(`Welcome back, ${user.name.split(' ')[0]}`);
    try {
      window.history.replaceState({}, '', window.location.pathname);
    } catch (e) {}
  };

  const handleLogout = async () => {
    try {
      const result = await apiFetch('/api/v1/auth/logout', { method: 'POST' });
      if (!result.ok) throw new Error();
    } catch {
      showToast('Could not sign out. Check your connection and try again.', 'error');
      return;
    }
    setWalletBalance(0);
    setIsBookingOpen(false);
    setIsDossierOpen(false);
    setIsMobileSidebarOpen(false);
    setCurrentUser(null);
    setActivePortal('customer');
    setActiveNav(DEFAULT_PORTAL_NAVS.customer);
    showToast('Signed out successfully.');
  };

  // RBAC Permission Check
  const isAuthorized = (portal) => isRoleAuthorizedForPortal(currentUser?.role, portal);

  // Session restore in progress: keep the screen calm instead of flashing the
  // sign-in page for a frame before the token check resolves.
  if (restoreError) return (
    <main className="min-h-screen grid place-items-center p-6 bg-slate-50">
      <div role="alert" className="text-center space-y-4">
        <h1 className="font-bold text-xl">We couldn’t check your session</h1>
        <p>Check your connection and try again.</p>
        <button className="rounded-xl bg-emerald-900 text-white px-5 py-3" onClick={() => {
          setRestoreError(false); setIsRestoringSession(true); setAttempt(value => value + 1);
        }}>Retry</button>
      </div>
    </main>
  );
  if (isRestoringSession) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <Loader2 className="w-6 h-6 animate-spin text-emerald-600" />
      </div>
    );
  }

  // Signed out: a dedicated full-screen authentication experience.
  if (!currentUser) {
    return (
      <AuthScreen
        initialView={resetToken ? 'reset' : 'signin'}
        resetToken={resetToken}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex font-sans antialiased">
      {/* 1. Sleek Left Sidebar (as in 10-operations-dashboard.jpg) */}
      <Sidebar
        activePortal={activePortal}
        activeNav={activeNav}
        setActiveNav={setActiveNav}
        currentUser={currentUser}
        onLogout={handleLogout}
        onOpenLogin={handleLogout}
        isMobileOpen={isMobileSidebarOpen}
        onCloseMobile={() => setIsMobileSidebarOpen(false)}
      />

      {/* 2. Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        {/* Top Header App Bar */}
        <TopHeader
          activeNav={activeNav}
          activePortal={activePortal}
          setActivePortal={handlePortalChange}
          currentUser={currentUser}
          walletBalance={walletBalance}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          onSearch={handleGlobalSearch}
          onToggleMobileSidebar={() => setIsMobileSidebarOpen(prev => !prev)}
        />

        {/* Dynamic Main Body Area */}
        <main className="flex-1 p-3 sm:p-5 lg:p-8 max-w-7xl w-full mx-auto space-y-4 sm:space-y-6 overflow-x-hidden min-w-0">
          {/* RBAC Access Denied Interceptor */}
          <React.Suspense fallback={<div role="status">Opening portal…</div>}>
          {!isAuthorized(activePortal) ? (
            <RbacGuard
              portalId={activePortal}
              currentUser={currentUser}
              onReturnToAllowed={() => {
                setActivePortal(currentUser.portal || 'customer');
                setActiveNav(DEFAULT_PORTAL_NAVS[currentUser.portal || 'customer'] || 'nearby_hubs');
              }}
              onSignOut={handleLogout}
            />
          ) : (
            <>
              {/* SURFACE 1: OPERATIONS CONSOLE (1:1 with 10-operations-dashboard.jpg) */}
              {activePortal === 'operations' && (
                <>
                  {activeNav === 'overview' && (
                    <DashboardOverview
                      onViewAllShipments={() => setActiveNav('shipments')}
                      onReviewVerification={() => setActiveNav('verification')}
                      onSelectShipment={handleGlobalSearch}
                    />
                  )}

                  {activeNav === 'shipments' && (
                    <ShipmentManagement
                      onSelectShipment={handleGlobalSearch}
                      onNewShipment={() => setIsBookingOpen(true)}
                    />
                  )}

                  {activeNav === 'verification' && (
                    <VerificationQueue />
                  )}

                  {activeNav === 'legacy_links' && (
                    <LegacyBoxLinkManagement currentUser={currentUser} />
                  )}

                  {activeNav === 'riders' && (
                    <RiderManagement
                      onSelectShipment={handleGlobalSearch}
                    />
                  )}

                  {activeNav === 'hubs' && (
                    <HubManagement
                      onSelectShipment={handleGlobalSearch}
                    />
                  )}

                  {activeNav === 'hub_applications' && (
                    <HubApplicationsPanel />
                  )}
                  {activeNav === 'rider_applications' && (
                    <RiderApplicationsPanel currentUser={currentUser} showToast={showToast} />
                  )}
                  {activeNav === 'team' && (
                    <TeamPanel currentUser={currentUser} showToast={showToast} />
                  )}
                  {activeNav === 'ground_truth' && (
                    <GroundTruthQueue currentUser={currentUser} showToast={showToast} />
                  )}

                  {activeNav === 'postcodes' && (
                    <PostcodeManagement />
                  )}

                  {activeNav === 'exceptions' && (
                    <ExceptionManagement />
                  )}

                  {activeNav === 'reports' && (
                    <ReportsManagement
                      onSelectShipment={handleGlobalSearch}
                    />
                  )}

                  {activeNav === 'audit' && (
                    <AuditLogManagement
                      onSelectShipment={handleGlobalSearch}
                    />
                  )}

                  {activeNav === 'settings' && (
                    <SettingsManagement />
                  )}
                </>
              )}

              {/* SURFACE 2: ENTERPRISE B2B PORTAL (1:1 with 05-enterprise-portal-board.jpg) */}
              {activePortal === 'enterprise' && (
                <EnterprisePortal
                  activeNav={activeNav}
                  setActiveNav={setActiveNav}
                />
              )}

              {/* SURFACE 3: CUSTOMER PORTAL (Comprehensive 11 Customer Features) */}
              {activePortal === 'customer' && (
                <CustomerDashboard
                  currentUser={currentUser}
                  onBookNewShipment={() => setIsBookingOpen(true)}
                  activeNav={activeNav}
                  setActiveNav={setActiveNav}
                />
              )}

              {/* SURFACE 4: HUB STATION HOST CONSOLE (1:1 with 03-hub-mobile-board.jpg & 09-hub-intake.jpg) */}
              {activePortal === 'hub_owner' && (
                <HubStationConsole
                  activeNav={activeNav}
                  setActiveNav={setActiveNav}
                  hubs={hubs}
                  showToast={showToast}
                />
              )}

              {/* SURFACE 5: RIDER RADAR CONSOLE (1:1 with 02-rider-mobile-board.jpg) */}
              {activePortal === 'rider' && (
                <RiderRadarConsole
                  activeNav={activeNav}
                  setActiveNav={setActiveNav}
                  hubs={hubs}
                  showToast={showToast}
                />
              )}
            </>
          )}
          </React.Suspense>
        </main>
      </div>

      <PaymentRecovery key={currentUser.id} onBalance={setWalletBalance} />
      {/* Floating Alert Toast */}
      {toast && (
        <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-2xl shadow-xl border text-xs font-bold flex items-center gap-2 ${
          toast.type === 'error'
            ? 'bg-rose-900 text-white border-rose-700'
            : 'bg-[#062419] text-white border-emerald-800'
        }`}>
          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          <span>{toast.message}</span>
        </div>
      )}

      {/* Booking Modal */}
      <React.Suspense fallback={<div role="status">Opening details…</div>}>
      {isBookingOpen && activePortal !== 'customer' && (
        <BookingModal
          isOpen={isBookingOpen}
          onClose={() => setIsBookingOpen(false)}
          hubs={hubs}
          currentUser={currentUser}
          onBookSuccess={newShipment => {
            showToast(`Booked shipment ${newShipment.tracking_code}!`);
            fetchHubs();
          }}
        />
      )}

      {/* Operations Chain-of-Custody Dossier Modal */}
      {isDossierOpen && <ShipmentDossierModal
        isOpen={isDossierOpen}
        onClose={() => setIsDossierOpen(false)}
        trackingCode={dossierTrackingCode}
        onActionSuccess={() => {
          showToast('Operational action logged to immutable custody ledger.');
        }}
      />}
      </React.Suspense>
    </div>
  );
}
