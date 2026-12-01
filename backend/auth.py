import argparse
import hashlib
import hmac
import secrets
from getpass import getpass

MIN_PASSWORD_LENGTH = 15
MAX_PASSWORD_LENGTH = 512


def hash_password(password, salt=None):
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=32768, r=8, p=1, maxmem=64 * 1024 * 1024)
    return f"{salt.hex()}:{digest.hex()}"


def verify_password(password, stored):
    salt, _ = stored.split(":", 1)
    return hmac.compare_digest(hash_password(password, bytes.fromhex(salt)), stored)


def token_digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def csrf_token(token):
    return token_digest("archive-csrf:" + token)


def valid_password_hash(value):
    try:
        salt, digest = (bytes.fromhex(part) for part in value.split(":"))
        return len(salt) == 16 and len(digest) == 64
    except ValueError:
        return False


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Generate the c2gnoEx administrator password hash")
    parser.parse_args()
    password = getpass("Password: ")
    if not MIN_PASSWORD_LENGTH <= len(password) <= MAX_PASSWORD_LENGTH:
        parser.error(f"The password must be {MIN_PASSWORD_LENGTH}–{MAX_PASSWORD_LENGTH} characters.")
    if password != getpass("Repeat password: "):
        parser.error("Passwords differ.")
    print(hash_password(password))
