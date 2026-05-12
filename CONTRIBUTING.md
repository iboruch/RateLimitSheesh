# Contributing

## Development

```bash
npm test
```

The test suite requires Node.js 18 or newer.

## Publish to npm

1. Confirm the package name is available:

```bash
npm view portable-rate-limit name
```

2. Log in and run the release checks:

```bash
npm login
npm test
npm pack --dry-run
```

3. Publish:

```bash
npm publish --access public
```

For later updates, change the version and publish again:

```bash
npm version patch
npm publish --access public
```
