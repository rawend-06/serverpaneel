# Printerdienst voor het Rawendpaneel: CUPS + omzetten naar PDF (LibreOffice, poppler, libheif).
# Draait als aparte container (serverpaneel-printer), zodat het paneel zelf klein en snel blijft.
FROM debian:bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 TZ=Europe/Brussels
RUN apt-get update && apt-get install -y --no-install-recommends \
      cups cups-client cups-bsd cups-filters cups-ipp-utils \
      ghostscript poppler-utils qpdf foomatic-db-compressed-ppds \
      libheif-examples python3 python3-pil \
      libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui \
      fonts-dejavu-core fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea fonts-noto-core \
      tini tzdata ca-certificates \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc /usr/share/man
COPY cupsd.conf /etc/cups/cupsd.conf
COPY rp-setup rp-convert rp-img2pdf entrypoint.sh /usr/local/bin/
RUN chmod 755 /usr/local/bin/rp-setup /usr/local/bin/rp-convert /usr/local/bin/rp-img2pdf /usr/local/bin/entrypoint.sh \
 && mkdir -p /spool /tmp/rp-home && chmod 1777 /tmp/rp-home
EXPOSE 631
HEALTHCHECK --interval=60s --timeout=5s CMD lpstat -r >/dev/null 2>&1 || exit 1
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
