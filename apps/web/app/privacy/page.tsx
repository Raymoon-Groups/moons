import type { Metadata } from 'next';
import { StaticPageShell, StaticSection } from '@/components/static/static-page';
import {
  DocIcon,
  EyeIcon,
  LockIcon,
  ShareIcon,
  UserCheckIcon,
} from '@/components/static/static-icons';

export const metadata: Metadata = {
  title: 'Privacy Policy — MoonsJob',
  description: 'How MoonsJob collects, uses, and protects your personal information.',
};

export default function PrivacyPage() {
  return (
    <StaticPageShell
      eyebrow="Legal"
      title="Privacy Policy"
      subtitle="Your privacy matters. This policy explains what data we collect and how we use and protect it."
      updated="29 December 2026"
      heroIcon={<LockIcon />}
    >
      <StaticSection heading="1. Information we collect" icon={<DocIcon />}>
        <ul className="list-disc space-y-2 pl-5">
          <li>Account details such as your name, email address, and password.</li>
          <li>
            If you use Sign in with Apple, Apple shares your name and email, or a private relay
            email.
          </li>
          <li>
            If you use Google sign-in, Google shares your name, email address, and profile photo.
          </li>
          <li>
            Profile information you provide, including your resume, skills, photos, and experience.
          </li>
          <li>Posts, comments, messages, and job applications you create.</li>
          <li>Usage data such as pages viewed and actions taken on the platform.</li>
          <li>
            On the iPhone app, if you allow tracking, advertising identifiers used to measure
            MoonsJob ads.
          </li>
        </ul>
      </StaticSection>

      <StaticSection heading="2. How we use your information" icon={<EyeIcon />}>
        <p>
          We use your information to operate the platform, match you with relevant jobs or
          candidates, enable messaging, and improve our services. We do not sell your personal data.
        </p>
      </StaticSection>

      <StaticSection heading="3. Sharing" icon={<ShareIcon />}>
        <p>
          Profile information you choose to make visible may be shown to recruiters and other users.
          We share data with service providers only as needed to run the platform, under
          appropriate safeguards. These include our hosting provider, email delivery, Sign in with
          Apple, Google sign-in, and Meta for ad measurement when you allow tracking in the iPhone
          app.
        </p>
      </StaticSection>

      <StaticSection heading="4. Data security" icon={<LockIcon />}>
        <p>
          We use industry-standard measures to protect your data. However, no method of transmission
          over the internet is completely secure, and we cannot guarantee absolute security.
        </p>
      </StaticSection>

      <StaticSection heading="5. Your rights" icon={<UserCheckIcon />}>
        <p>
          You can access, update, or delete your profile information at any time from your account
          settings. To permanently delete your account, use{' '}
          <a href="/settings/security" className="font-semibold text-moons-blue hover:underline">
            Settings → Security → Delete account
          </a>
          , or see{' '}
          <a href="/delete-account" className="font-semibold text-moons-blue hover:underline">
            Delete account
          </a>
          . In the iPhone app, open Settings → Delete account. You can report posts, comments,
          messages, jobs, and profiles, and block other users. If you cannot sign in, contact{' '}
          <a
            href="mailto:support@moonsjob.com"
            className="font-semibold text-moons-blue hover:underline"
          >
            support@moonsjob.com
          </a>
          .
        </p>
      </StaticSection>
    </StaticPageShell>
  );
}
