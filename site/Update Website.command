#!/bin/bash
# Copies the latest web app (../web) into site/app so the website's "Use in browser" is current.
cd "$(dirname "$0")"
rm -rf app && cp -R ../web app && echo "site/app updated from web/"
