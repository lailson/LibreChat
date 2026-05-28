#!/usr/bin/env bash
#
# labschat — run once per clone.
#
# Enables the merge=ours driver used by .gitattributes (Tier-1 owned files)
# and rerere so upstream-merge conflict resolutions are recorded & replayed.

git config merge.ours.driver true || exit
git config rerere.enabled true || exit

echo 'labschat: merge.ours.driver + rerere configured.'
