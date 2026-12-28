NIX01 devops account
--------------------
Release deployments are edited in /opt/deploy/deploy.sh. The deploy agent on
this host runs it as the nix01root service account every few seconds, and its
log is appended to /tmp/deploy.log.
