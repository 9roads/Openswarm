#!/usr/bin/perl
# The Git image provides Perl. Validate the exact bytes that will be committed
# before creating a blob, without printing rejected text in diagnostics.
use strict;
use warnings;

binmode STDIN, ':raw';
binmode STDOUT, ':raw';
my $limit = 32 * 1024;
my $size = read(STDIN, my $bytes, $limit + 1);
die "Expected 1 to $limit bytes of reviewed Markdown\n"
    unless defined($size) && $size > 0 && $size <= $limit && eof(STDIN);

my $text = $bytes;
die "Expected UTF-8 Markdown without NUL bytes\n"
    unless utf8::decode($text) && $text !~ /[\0\x{d800}-\x{dfff}]|[^\x00-\x{10ffff}]/;

# Match the CLI's trim() and lib/protocol.ts secretPattern. JavaScript uses
# Unicode whitespace, ASCII word boundaries and two UTF-16 units per astral character.
$text =~ s/[\x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]/\t/g;
$text =~ s/[\x{10000}-\x{10ffff}]/!!/g;
die "Expected nonblank mission instructions\n" unless $text =~ /\S/a;
die "Potential secret in mission instructions\n"
    if $text =~ /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:AKIA[A-Z\d]{16}|AQ\.[\w-]{32,}|AIza[\w-]{35}|gh[pousr]_[\w]{24,}|github_pat_[\w]{20,}|sk-[\w-]{20,}|oat_[\w-]{10,})|(?:password|api[_-]?key|access[_-]?token)["']?\s*[:=]\s*["']?[^\s"']{8,}/iaa;

print STDOUT $bytes or die "Cannot write mission instructions\n";
close STDOUT or die "Cannot write mission instructions\n";
