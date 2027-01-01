import React, { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import {
  LogIn,
  UserPlus,
  AlertCircle,
  Upload,
  Eye,
  EyeOff,
  KeyRound,
  CheckCircle2,
  ArrowLeft,
} from 'lucide-react';
import { readImageFileAsDataUrl } from '../utils/imageUpload';

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

type AuthModalMode = 'signin' | 'register' | 'forgot' | 'reset';

export const LoginModal: React.FC<Props> = ({ isOpen, onClose }) => {
  const { login, registerApplicant } = useAuth();
  const [mode, setMode] = useState<AuthModalMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');

  // Forgot / Reset password state
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [devResetToken, setDevResetToken] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setMode('signin');
    setError(null);
    setInfoMessage(null);
    setPassword('');
    setShowPassword(false);
  }, [isOpen]);

  if (!isOpen) return null;

  const isRegistering = mode === 'register';

  const switchMode = (nextMode: AuthModalMode) => {
    setMode(nextMode);
    setError(null);
    setInfoMessage(null);
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await readImageFileAsDataUrl(file, { maxDimension: 480, quality: 0.85 });
      setPhotoUrl(dataUrl);
    } catch (err: any) {
      setError(err.message || 'Could not process selected photo.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);

    if (mode === 'forgot') {
      setLoading(true);
      try {
        const res = await api.forgotPassword(email);
        setInfoMessage(res.message);
        setDevResetToken(res.devResetToken || null);
      } catch (err: any) {
        setError(err.message || 'Could not initiate password reset.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (mode === 'reset') {
      if (newPassword.length < 6) {
        setError('New password must be at least 6 characters long.');
        return;
      }
      if (newPassword !== confirmNewPassword) {
        setError('New password and confirmation do not match.');
        return;
      }
      setLoading(true);
      try {
        const res = await api.resetPassword(resetToken, newPassword);
        setPassword('');
        setResetToken('');
        setNewPassword('');
        setConfirmNewPassword('');
        setDevResetToken(null);
        setMode('signin');
        setInfoMessage(res.message || 'Password updated. Sign in with your new credentials.');
      } catch (err: any) {
        setError(err.message || 'Unable to reset password.');
      } finally {
        setLoading(false);
      }
      return;
    }

    setLoading(true);
    try {
      if (mode === 'register') {
        await registerApplicant({ email, password, fullName, phone, photoUrl });
      } else {
        await login(email, password);
      }
      onClose();
    } catch (err: any) {
      setError(err.message || 'Authentication failed. Please verify credentials.');
    } finally {
      setLoading(false);
    }
  };

  const fillQuickDemo = (demoEmail: string) => {
    setEmail(demoEmail);
    setPassword('Password123!');
  };

  const startFreshTestApplicant = () => {
    const uniqueEmail = `test.applicant.${Date.now()}@example.com`;
    setError(null);
    setInfoMessage(null);
    setFullName('TEST APPLICANT');
    setEmail(uniqueEmail);
    setPassword('TestApplicant123!');
    setPhone('');
    setPhotoUrl('');
    setMode('register');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-md w-full border border-slate-200 dark:border-slate-800 overflow-hidden my-auto">
        <div className="p-6 bg-linear-to-r from-emerald-950 via-emerald-900 to-slate-900 text-white flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xl">🌾</span>
              <span className="font-bold text-base tracking-wide text-amber-300">EDOCASTI PORTAL</span>
            </div>
            <h2 className="text-lg font-bold mt-1">
              {mode === 'register'
                ? 'Create Applicant Account'
                : mode === 'forgot'
                ? 'Recover Account Access'
                : mode === 'reset'
                ? 'Set New Password'
                : 'Portal Sign In'}
            </h2>
            <p className="text-xs text-emerald-200">
              {mode === 'register'
                ? 'Sign up for 2025/2026 ND & HND Admission Screening'
                : mode === 'forgot'
                ? 'Request a time-limited single-use password reset token'
                : mode === 'reset'
                ? 'Enter your reset token and choose a new password'
                : 'Enter your institutional email and secure credentials'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close authentication modal"
            className="text-white/70 hover:text-white p-2 rounded-lg hover:bg-white/10 transition cursor-pointer"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
          {error && (
            <div role="alert" className="p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-xl text-xs text-red-700 dark:text-red-400 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-500 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {infoMessage && (
            <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-xl text-xs text-emerald-900 dark:text-emerald-200 space-y-2">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 mt-0.5" />
                <span>{infoMessage}</span>
              </div>
              {devResetToken && (
                <div className="pt-2 border-t border-emerald-200 dark:border-emerald-800 space-y-1.5">
                  <div className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
                    Staging Preview Reset Token (15 min expiry):
                  </div>
                  <div className="font-mono text-[11px] break-all bg-white dark:bg-slate-900 p-2 rounded border border-emerald-200 dark:border-emerald-800 select-all">
                    {devResetToken}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setResetToken(devResetToken);
                      switchMode('reset');
                    }}
                    className="w-full py-1.5 bg-emerald-800 hover:bg-emerald-900 text-white font-bold rounded-lg text-[11px] cursor-pointer"
                  >
                    Continue with Reset Token →
                  </button>
                </div>
              )}
            </div>
          )}

          {isRegistering && (
            <>
              <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
                <div className="w-14 h-16 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 overflow-hidden flex items-center justify-center shrink-0">
                  {photoUrl ? (
                    <img src={photoUrl} alt="Passport Preview" className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-[10px] text-slate-400 font-semibold text-center px-1">Photo</span>
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                    Passport Photograph (Required for ID & Admission Letter)
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mb-1.5">
                    Used on your Admission Letter, Student ID Card, and Transcript.
                  </p>
                  <label className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-semibold rounded-lg cursor-pointer">
                    <Upload className="w-3 h-3" /> {photoUrl ? 'Change Photo' : 'Upload Passport'}
                    <input type="file" accept="image/*" onChange={handlePhotoUpload} className="hidden" />
                  </label>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Full Name (Surname First)
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. Omoregie Osaretin David"
                  className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Mobile Phone Number
                </label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="e.g. +234 803 123 4567"
                  className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </>
          )}

          {(mode === 'signin' || mode === 'register' || mode === 'forgot') && (
            <div>
              <label htmlFor="auth-email" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {isRegistering ? 'Email Address' : mode === 'signin' ? 'Email Address or Username' : 'Account Email'}
              </label>
              <input
                id="auth-email"
                type={mode === 'signin' ? 'text' : 'email'}
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={mode === 'signin' ? 'e.g. dean.agric@edocasti.edu.ng or username' : 'e.g. applicant@gmail.com'}
                className="w-full px-3 py-2 text-sm border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          )}

          {(mode === 'signin' || mode === 'register') && (
            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="auth-password" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Password
                </label>
                {mode === 'signin' && (
                  <button
                    type="button"
                    onClick={() => switchMode('forgot')}
                    className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    Forgot Password?
                  </button>
                )}
              </div>
              <div className="relative">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full pl-3 pr-10 py-2 text-sm border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          {mode === 'reset' && (
            <>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Password Reset Token *
                </label>
                <input
                  type="text"
                  required
                  value={resetToken}
                  onChange={(e) => setResetToken(e.target.value)}
                  placeholder="Paste your single-use reset token"
                  className="w-full px-3 py-2 text-xs font-mono border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  New Password *
                </label>
                <div className="relative">
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimum 6 characters"
                    className="w-full pl-3 pr-10 py-2 text-sm border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((prev) => !prev)}
                    aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                    className="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Confirm New Password *
                </label>
                <div className="relative">
                  <input
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="Re-enter new password"
                    className="w-full pl-3 pr-10 py-2 text-sm border border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-white rounded-lg focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    className="absolute inset-y-0 right-0 px-3 flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 bg-emerald-800 hover:bg-emerald-900 disabled:opacity-60 text-white font-semibold rounded-lg text-sm transition flex items-center justify-center gap-2 cursor-pointer shadow-xs"
          >
            {loading ? (
              mode === 'forgot'
                ? 'Generating Reset Token...'
                : mode === 'reset'
                ? 'Resetting Password...'
                : 'Authenticating...'
            ) : mode === 'register' ? (
              <>
                <UserPlus className="w-4 h-4" /> Create Account &amp; Proceed
              </>
            ) : mode === 'forgot' ? (
              <>
                <KeyRound className="w-4 h-4" /> Request Reset Token
              </>
            ) : mode === 'reset' ? (
              <>
                <KeyRound className="w-4 h-4" /> Save New Password
              </>
            ) : (
              <>
                <LogIn className="w-4 h-4" /> Secure Sign In
              </>
            )}
          </button>

          {mode === 'forgot' && (
            <div className="flex items-center justify-between text-xs pt-1">
              <button
                type="button"
                onClick={() => switchMode('signin')}
                className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:underline font-semibold cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Back to Sign In
              </button>
              <button
                type="button"
                onClick={() => switchMode('reset')}
                className="text-emerald-700 dark:text-emerald-400 hover:underline font-semibold cursor-pointer"
              >
                I already have a token →
              </button>
            </div>
          )}

          {mode === 'reset' && (
            <div className="flex items-center justify-between text-xs pt-1">
              <button
                type="button"
                onClick={() => switchMode('signin')}
                className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:underline font-semibold cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Back to Sign In
              </button>
              <button
                type="button"
                onClick={() => switchMode('forgot')}
                className="text-emerald-700 dark:text-emerald-400 hover:underline font-semibold cursor-pointer"
              >
                Request a new token
              </button>
            </div>
          )}

          {mode === 'signin' && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
              <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 block mb-2">
                Quick Access Logins (Password: <code>Password123!</code>):
              </span>
              <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                {[
                  { label: 'Super Admin', email: 'superadmin@edocasti.edu.ng' },
                  { label: 'Rector', email: 'rector@edocasti.edu.ng' },
                  { label: 'Dean (Agric)', email: 'dean.agric@edocasti.edu.ng' },
                  { label: 'Dean (Science)', email: 'dean.science@edocasti.edu.ng' },
                  { label: 'Registrar', email: 'registrar@edocasti.edu.ng' },
                  { label: 'HOD Agric', email: 'hod.agric@edocasti.edu.ng' },
                  { label: 'Exam Officer', email: 'examofficer@edocasti.edu.ng' },
                  { label: 'Lecturer', email: 'lecturer.agric@edocasti.edu.ng' },
                  { label: 'Bursar', email: 'bursar@edocasti.edu.ng' },
                  { label: 'Admissions Officer', email: 'admissions@edocasti.edu.ng' },
                  { label: 'Student (Blessing)', email: 'student.agric@edocasti.edu.ng' },
                  { label: 'Applicant (Jerry)', email: 'applicant.jerry@gmail.com' },
                ].map((acc) => (
                  <button
                    key={acc.email}
                    type="button"
                    onClick={() => fillQuickDemo(acc.email)}
                    className="p-1.5 rounded bg-slate-100 dark:bg-slate-800 dark:text-slate-200 hover:bg-emerald-100 dark:hover:bg-emerald-950 text-left font-medium truncate cursor-pointer"
                  >
                    {acc.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={startFreshTestApplicant}
                className="w-full mt-3 p-2.5 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 text-xs font-bold transition cursor-pointer"
              >
                + Create Fresh Test Applicant
              </button>
            </div>
          )}

          {(mode === 'signin' || mode === 'register') && (
            <div className="text-center pt-2 text-xs">
              {isRegistering ? (
                <button
                  type="button"
                  onClick={() => switchMode('signin')}
                  className="text-emerald-700 dark:text-emerald-400 hover:underline font-semibold cursor-pointer"
                >
                  Already have an account? Sign In
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className="text-emerald-700 dark:text-emerald-400 hover:underline font-semibold cursor-pointer"
                >
                  New applicant? Create an admission account
                </button>
              )}
            </div>
          )}
        </form>
      </div>
    </div>
  );
};
