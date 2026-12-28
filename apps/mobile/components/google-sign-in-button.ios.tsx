import { Ionicons } from '@expo/vector-icons';
import * as AppleAuthentication from 'expo-apple-authentication';
import { router } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { UserRole, type AuthResponse } from '@moons/shared';
import { useAuthSurface } from '@/components/auth-layout';
import { ApiError, apiFetch, googleAuthRequest, NetworkError } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { getPostAuthPath } from '@/lib/auth-redirect';
import { GOOGLE_CLIENT_ID, GOOGLE_IOS_CLIENT_ID } from '@/lib/config';
import { isExpoGo } from '@/lib/expo-runtime';
import { fontStyle } from '@/lib/font-style';
import { logLogin } from '@/lib/meta-events';
import { theme } from '@/lib/theme';
import { ErrorText } from './ui';

type GoogleSignInButtonProps = { role?: UserRole };

const googleEnabled = Boolean(GOOGLE_CLIENT_ID && GOOGLE_IOS_CLIENT_ID) && !isExpoGo;
let googleConfigured = false;

function GoogleMark({ size = 22 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48">
      <Path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <Path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <Path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <Path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </Svg>
  );
}

function errorMessage(err: unknown, fallback: string) {
  if (err instanceof ApiError || err instanceof NetworkError) return err.message;
  return fallback;
}

/** Apple returns the user's name only on the first authorization, so keep it for retries. */
async function resolveAppleName(credential: AppleAuthentication.AppleAuthenticationCredential) {
  const key = `apple-name-${credential.user.replace(/[^\w.-]/g, '_')}`;
  const name = credential.fullName
    ? AppleAuthentication.formatFullName(credential.fullName).trim()
    : '';
  try {
    if (name) {
      await SecureStore.setItemAsync(key, name);
      return name;
    }
    return (await SecureStore.getItemAsync(key)) ?? undefined;
  } catch {
    return name || undefined;
  }
}

export function GoogleSignInButton({ role = UserRole.CANDIDATE }: GoogleSignInButtonProps) {
  const { signIn } = useAuth();
  const onDark = useAuthSurface() === 'dark';
  const [appleAvailable, setAppleAvailable] = useState(false);
  const [pending, setPending] = useState<'apple' | 'google' | null>(null);
  const [error, setError] = useState('');
  const busy = useRef(false);

  useEffect(() => {
    if (isExpoGo) return;
    let active = true;
    AppleAuthentication.isAvailableAsync()
      .then((available) => {
        if (active) setAppleAvailable(available);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        stack: { gap: 12 },
        apple: { width: '100%', height: 56 },
        google: {
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 12,
          minHeight: 56,
          borderWidth: 1,
          borderColor: onDark ? 'rgba(255,255,255,0.22)' : '#DADCE0',
          borderRadius: theme.radius.full,
          paddingVertical: 16,
          paddingHorizontal: 22,
          backgroundColor: onDark ? 'rgba(255,255,255,0.08)' : '#FFFFFF',
          shadowColor: '#0f172a',
          shadowOffset: { width: 0, height: 4 },
          shadowOpacity: onDark ? 0 : 0.08,
          shadowRadius: 10,
        },
        googleText: {
          color: onDark ? '#F5F8FF' : '#3C4043',
          ...fontStyle('semibold'),
          fontSize: 16,
          letterSpacing: 0.15,
        },
        busy: { opacity: 0.55 },
      }),
    [onDark],
  );

  async function finish(data: AuthResponse, method: 'apple' | 'google') {
    await signIn(data);
    void logLogin({ fb_registration_method: method });
    router.replace(getPostAuthPath(data.user) as never);
  }

  async function run(method: 'apple' | 'google', action: () => Promise<void>, fallback: string) {
    if (busy.current) return;
    busy.current = true;
    setPending(method);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err, fallback));
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  function handleApple() {
    void run(
      'apple',
      async () => {
        let credential: AppleAuthentication.AppleAuthenticationCredential;
        try {
          credential = await AppleAuthentication.signInAsync({
            requestedScopes: [
              AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
              AppleAuthentication.AppleAuthenticationScope.EMAIL,
            ],
          });
        } catch (err) {
          if ((err as { code?: string }).code === 'ERR_REQUEST_CANCELED') return;
          throw err;
        }

        if (!credential.identityToken) {
          setError('Apple sign-in failed. Try again.');
          return;
        }

        const fullName = await resolveAppleName(credential);
        const data = await apiFetch<AuthResponse>('/auth/apple', {
          method: 'POST',
          body: JSON.stringify({
            identityToken: credential.identityToken,
            role,
            ...(fullName ? { fullName: fullName.slice(0, 120) } : {}),
          }),
        });
        await finish(data, 'apple');
      },
      'Apple sign-in failed. Try again.',
    );
  }

  function handleGoogle() {
    void run(
      'google',
      async () => {
        const { GoogleSignin, isErrorWithCode, isSuccessResponse, statusCodes } = await import(
          '@react-native-google-signin/google-signin'
        );
        if (!googleConfigured) {
          GoogleSignin.configure({
            iosClientId: GOOGLE_IOS_CLIENT_ID,
            webClientId: GOOGLE_CLIENT_ID,
            offlineAccess: false,
          });
          googleConfigured = true;
        }

        let idToken: string | null;
        try {
          const response = await GoogleSignin.signIn();
          if (!isSuccessResponse(response)) return;
          idToken = response.data.idToken;
        } catch (err) {
          if (isErrorWithCode(err) && err.code === statusCodes.SIGN_IN_CANCELLED) return;
          throw err;
        }

        if (!idToken) {
          setError('Google sign-in failed. Try again.');
          return;
        }
        await finish(await googleAuthRequest(idToken, role), 'google');
      },
      'Google sign-in failed. Try again.',
    );
  }

  if (!appleAvailable && !googleEnabled) return null;

  return (
    <View style={styles.stack}>
      {appleAvailable ? (
        <AppleAuthentication.AppleAuthenticationButton
          buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
          buttonStyle={
            onDark
              ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE
              : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK
          }
          cornerRadius={28}
          style={[styles.apple, pending ? styles.busy : null]}
          onPress={handleApple}
        />
      ) : null}
      {googleEnabled ? (
        <Pressable
          onPress={handleGoogle}
          disabled={pending !== null}
          style={({ pressed }) => [
            styles.google,
            pending !== null && styles.busy,
            pressed && { opacity: 0.92, transform: [{ scale: 0.985 }] },
          ]}
        >
          {pending === 'google' ? (
            <ActivityIndicator color={onDark ? '#F5F8FF' : '#3C4043'} />
          ) : (
            <>
              {onDark ? <Ionicons name="logo-google" size={22} color="#F5F8FF" /> : <GoogleMark />}
              <Text style={styles.googleText}>Continue with Google</Text>
            </>
          )}
        </Pressable>
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
    </View>
  );
}
