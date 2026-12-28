import { router } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { UserRole } from '@moons/shared';
import { AuthLayout } from '@/components/auth-layout';
import { SelectField } from '@/components/profile/select-field';
import {
  ErrorText,
  FieldLabel,
  Input,
  PrimaryButton,
} from '@/components/ui';
import { completeOnboarding } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { logCompleteRegistration } from '@/lib/meta-events';
import { INDIAN_CITY_OPTIONS } from '@/lib/location-suggestions';
import { COMPANY_SIZE_OPTIONS, INDUSTRY_OPTIONS } from '@/lib/profile-constants';
import { parseResumeFile } from '@/lib/resume-parse';
import { useTheme } from '@/lib/theme-context';
import { theme } from '@/lib/theme';
import { appendUploadFile } from '@/lib/upload-file';

export default function OnboardingScreen() {
  const { user, ready, updateUser } = useAuth();
  const { colors } = useTheme();
  const isRecruiter = user?.role === UserRole.RECRUITER;

  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [location, setLocation] = useState('');
  const [headline, setHeadline] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [designation, setDesignation] = useState('');
  const [companyWebsite, setCompanyWebsite] = useState('');
  const [companySize, setCompanySize] = useState('');
  const [industry, setIndustry] = useState('');
  const [resume, setResume] = useState<DocumentPicker.DocumentPickerAsset | null>(null);
  const [parsingResume, setParsingResume] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        resumeButton: {
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: theme.radius.md,
          padding: 14,
          backgroundColor: colors.surface,
          marginBottom: 8,
        },
        resumeText: { color: colors.foreground, fontSize: 14 },
        parseHint: { marginTop: 6, fontSize: 12, color: colors.muted },
      }),
    [colors],
  );

  useEffect(() => {
    if (ready && !user) router.replace('/login');
    if (ready && user?.onboardingCompleted) router.replace('/(tabs)');
  }, [ready, user]);

  useEffect(() => {
    if (Platform.OS !== 'ios' || !user?.fullName) return;
    const knownName = user.fullName;
    setFullName((current) => current || knownName);
  }, [user?.fullName]);

  async function pickResume() {
    const result = await DocumentPicker.getDocumentAsync({
      type: ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      copyToCacheDirectory: true,
    });
    if (result.canceled || !result.assets[0]) return;

    const asset = result.assets[0];
    setResume(asset);
    setParsingResume(true);
    setError('');
    try {
      const parsed = await parseResumeFile(asset);
      if (parsed.fullName) setFullName(parsed.fullName);
      if (parsed.phone) setPhone(parsed.phone);
      if (parsed.location) setLocation(parsed.location);
      if (parsed.headline) setHeadline(parsed.headline);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not parse resume');
    } finally {
      setParsingResume(false);
    }
  }

  async function handleSubmit() {
    if (!user) return;
    setError('');

    const phoneDigits = phone.replace(/\D/g, '');
    if (phoneDigits.length !== 10) {
      setError('Phone number must be exactly 10 digits');
      return;
    }
    if (!location.trim()) {
      setError(isRecruiter ? 'Please select your office city' : 'Please enter your location');
      return;
    }

    setLoading(true);
    try {
      const fd = new FormData();
      if (isRecruiter) {
        fd.append('companyName', companyName);
        fd.append('designation', designation);
        fd.append('companyWebsite', companyWebsite);
        fd.append('companySize', companySize);
        fd.append('phone', phoneDigits);
        fd.append('location', location.trim());
        if (fullName.trim()) fd.append('fullName', fullName);
        if (industry.trim()) fd.append('industry', industry);
      } else {
        fd.append('fullName', fullName);
        fd.append('phone', phoneDigits);
        fd.append('location', location.trim());
        if (headline.trim()) fd.append('headline', headline);
        if (resume) {
          await appendUploadFile(fd, 'resume', {
            uri: resume.uri,
            name: resume.name,
            mimeType: resume.mimeType ?? 'application/pdf',
          });
        }
      }
      const result = await completeOnboarding(fd);
      await updateUser(result.user);
      void logCompleteRegistration({
        fb_registration_method: isRecruiter ? 'recruiter' : 'jobseeker',
      });
      router.replace('/(tabs)');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to complete onboarding');
    } finally {
      setLoading(false);
    }
  }

  if (!user) return null;

  return (
    <AuthLayout
      title={isRecruiter ? 'Set up your company' : 'Complete your profile'}
      subtitle={
        isRecruiter
          ? 'Tell candidates about your company so you can start posting jobs.'
          : 'Add a few details so recruiters can find you and you can apply faster.'
      }
    >
      {isRecruiter ? (
        <>
          <FieldLabel>Company name</FieldLabel>
          <Input value={companyName} onChangeText={setCompanyName} placeholder="Acme Inc." />
          <FieldLabel>Your designation</FieldLabel>
          <Input value={designation} onChangeText={setDesignation} placeholder="HR Manager" />
          <FieldLabel>Company website</FieldLabel>
          <Input value={companyWebsite} onChangeText={setCompanyWebsite} placeholder="https://" />
          <SelectField
            label="Company size"
            value={companySize}
            options={COMPANY_SIZE_OPTIONS.map((o) => ({ label: o, value: o }))}
            onChange={setCompanySize}
          />
          <FieldLabel>Phone number</FieldLabel>
          <Input
            value={phone}
            onChangeText={(v) => setPhone(v.replace(/\D/g, '').slice(0, 10))}
            keyboardType="phone-pad"
            placeholder="10-digit mobile number"
            maxLength={10}
          />
          <SelectField
            label="Office city"
            value={location}
            options={INDIAN_CITY_OPTIONS.map((city) => ({ label: city, value: city }))}
            onChange={setLocation}
            placeholder="Select city"
          />
          <SelectField
            label="Industry"
            value={industry}
            options={INDUSTRY_OPTIONS.map((o) => ({ label: o, value: o }))}
            onChange={setIndustry}
          />
          <FieldLabel>Your name (optional)</FieldLabel>
          <Input value={fullName} onChangeText={setFullName} placeholder="Full name" />
        </>
      ) : (
        <>
          <FieldLabel>Full name</FieldLabel>
          <Input value={fullName} onChangeText={setFullName} placeholder="Your full name" />
          <FieldLabel>Phone</FieldLabel>
          <Input
            value={phone}
            onChangeText={(v) => setPhone(v.replace(/\D/g, '').slice(0, 10))}
            keyboardType="phone-pad"
            placeholder="10-digit mobile number"
            maxLength={10}
          />
          <SelectField
            label="Location"
            value={location}
            options={INDIAN_CITY_OPTIONS.map((city) => ({ label: city, value: city }))}
            onChange={setLocation}
            placeholder="Select city"
          />
          <FieldLabel>Headline (optional)</FieldLabel>
          <Input value={headline} onChangeText={setHeadline} placeholder="e.g. Frontend Developer" />
          <FieldLabel>Resume (optional)</FieldLabel>
          <Pressable onPress={pickResume} disabled={parsingResume} style={styles.resumeButton}>
            <Text style={styles.resumeText}>
              {parsingResume ? 'Parsing resume…' : resume ? resume.name : 'Upload resume (PDF or DOC)'}
            </Text>
          </Pressable>
          {parsingResume ? (
            <View style={{ marginBottom: 8 }}>
              <ActivityIndicator color={colors.blue} />
            </View>
          ) : (
            <Text style={styles.parseHint}>We'll auto-fill your name, phone, location, and headline when possible.</Text>
          )}
        </>
      )}
      {error ? <ErrorText>{error}</ErrorText> : null}
      <PrimaryButton
        label={loading ? 'Saving…' : 'Continue to dashboard'}
        onPress={handleSubmit}
        loading={loading}
      />
    </AuthLayout>
  );
}

