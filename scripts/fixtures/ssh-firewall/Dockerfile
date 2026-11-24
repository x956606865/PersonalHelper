FROM debian:bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ufw openssh-server zsh nftables python3 sudo firewalld dbus \
    && mkdir -p /run/sshd
