# Security policy

## Supported versions

Security fixes target the current main branch. Older snapshots and development branches have no separate patch stream.

## Private vulnerability reporting

Use [GitHub private vulnerability reporting](https://github.com/SKfaizan-786/sitetwin/security/advisories/new) when available or email **faizanuddinsk56@gmail.com**. Keep details out of public issues and pull requests.

Include the affected route, version or commit, account role, impact and steps to reproduce with synthetic data. Omit passwords, tokens, join codes, personal information and incident media. Please coordinate disclosure with the maintainer.

## Data handling and access

- Incident photos are scheduled for automatic purge after 24 hours. The device computes acoustic measurements locally. SiteTwin retains no raw audio.
- The API scopes data to the authenticated facility and checks role permissions. Only facility managers can resolve work orders.
- Account passwords require at least 12 characters. Browser session credentials use HttpOnly cookies.
- Demo role sessions use signed, expiring cookies. Demo activity and jobs are shared across visitors. Use synthetic reports only.
